use std::{
    net::{IpAddr, SocketAddr},
    sync::OnceLock,
    time::Duration,
};
use tokio::{
    io::{copy_bidirectional, AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Mutex,
    time::timeout,
};

const MAX_PROXY_HEADER_BYTES: usize = 16 * 1024;
const CONNECT_ESTABLISHED: &[u8] = b"HTTP/1.1 200 Connection Established\r\nProxy-Agent: MidoAnimeSync\r\n\r\n";

static PROXY_ADDRESS: OnceLock<Mutex<Option<SocketAddr>>> = OnceLock::new();

/// Starts a loopback-only HTTP CONNECT proxy for the AnimeGO WebView.
///
/// The proxy never terminates TLS. It only resolves the CONNECT hostname with
/// the DNS provider currently selected in Mido, opens a TCP tunnel, and passes
/// encrypted bytes through unchanged.
pub async fn start() -> Result<reqwest::Url, String> {
    let address_lock = PROXY_ADDRESS.get_or_init(|| Mutex::new(None));
    let mut address = address_lock.lock().await;

    if let Some(existing) = *address {
        return proxy_url(existing);
    }

    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .map_err(|error| format!("Could not start the local AnimeGO network proxy: {error}"))?;
    let local_address = listener
        .local_addr()
        .map_err(|error| format!("Could not inspect the local AnimeGO proxy: {error}"))?;

    tokio::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((stream, peer)) => {
                    // The listener is bound to IPv4 loopback only. Never expose
                    // this CONNECT proxy to the local network.
                    if !peer.ip().is_loopback() {
                        continue;
                    }
                    tokio::spawn(async move {
                        if let Err(error) = handle_connection(stream).await {
                            log::debug!(
                                target: "mido::animego::webview_proxy",
                                "Local proxy connection ended: {error}"
                            );
                        }
                    });
                }
                Err(error) => {
                    log::error!(
                        target: "mido::animego::webview_proxy",
                        "Local proxy accept failed: {error}"
                    );
                    break;
                }
            }
        }
    });

    *address = Some(local_address);
    proxy_url(local_address)
}

fn proxy_url(address: SocketAddr) -> Result<reqwest::Url, String> {
    reqwest::Url::parse(&format!("http://{address}"))
        .map_err(|_| "Could not construct the local AnimeGO proxy address.".to_string())
}

async fn handle_connection(mut client: TcpStream) -> Result<(), String> {
    let header = match read_header(&mut client).await {
        Ok(header) => header,
        Err(error) => {
            let _ = write_proxy_error(&mut client, "400 Bad Request").await;
            return Err(error);
        }
    };

    let (hostname, port) = match parse_connect_target(&header) {
        Ok(target) => target,
        Err(error) => {
            let _ = write_proxy_error(&mut client, "400 Bad Request").await;
            return Err(error);
        }
    };

    let destinations = match timeout(
        Duration::from_secs(12),
        crate::network_dns::resolve_host_addresses(&hostname, port),
    )
    .await
    {
        Ok(Ok(destinations)) => destinations,
        Ok(Err(error)) => {
            let _ = write_proxy_error(&mut client, "502 Bad Gateway").await;
            return Err(format!("DNS resolution failed for {hostname}: {error}"));
        }
        Err(_) => {
            let _ = write_proxy_error(&mut client, "504 Gateway Timeout").await;
            return Err(format!("DNS resolution timed out for {hostname}."));
        }
    };

    let mut upstream = None;
    for destination in destinations.into_iter().take(8) {
        match timeout(Duration::from_secs(8), TcpStream::connect(destination)).await {
            Ok(Ok(stream)) => {
                upstream = Some(stream);
                break;
            }
            Ok(Err(error)) => {
                log::debug!(
                    target: "mido::animego::webview_proxy",
                    "Could not connect to resolved public endpoint {destination}: {error}"
                );
            }
            Err(_) => {
                log::debug!(
                    target: "mido::animego::webview_proxy",
                    "Connection to resolved public endpoint {destination} timed out"
                );
            }
        }
    }

    let Some(mut upstream) = upstream else {
        let _ = write_proxy_error(&mut client, "502 Bad Gateway").await;
        return Err(format!("No resolved endpoint accepted a connection for {hostname}."));
    };

    client
        .write_all(CONNECT_ESTABLISHED)
        .await
        .map_err(|error| format!("Could not establish the browser tunnel: {error}"))?;

    let _ = copy_bidirectional(&mut client, &mut upstream).await;
    Ok(())
}

async fn read_header(stream: &mut TcpStream) -> Result<Vec<u8>, String> {
    let mut header = Vec::with_capacity(1024);
    let mut byte = [0_u8; 1];

    loop {
        if header.len() >= MAX_PROXY_HEADER_BYTES {
            return Err("Proxy request header exceeded the size limit.".into());
        }
        let count = stream
            .read(&mut byte)
            .await
            .map_err(|error| format!("Could not read proxy request: {error}"))?;
        if count == 0 {
            return Err("Browser closed the proxy request before sending headers.".into());
        }
        header.push(byte[0]);
        if header.ends_with(b"\r\n\r\n") {
            return Ok(header);
        }
    }
}

fn parse_connect_target(header: &[u8]) -> Result<(String, u16), String> {
    let header = std::str::from_utf8(header)
        .map_err(|_| "Proxy request header is not valid UTF-8.".to_string())?;
    let request_line = header
        .lines()
        .next()
        .ok_or_else(|| "Proxy request line is missing.".to_string())?;
    let mut parts = request_line.split_whitespace();

    if parts.next() != Some("CONNECT") {
        return Err("Only HTTPS CONNECT requests are supported by the local proxy.".into());
    }
    let authority = parts
        .next()
        .ok_or_else(|| "Proxy CONNECT destination is missing.".to_string())?;
    let version = parts
        .next()
        .ok_or_else(|| "Proxy HTTP version is missing.".to_string())?;
    if !matches!(version, "HTTP/1.0" | "HTTP/1.1") || parts.next().is_some() {
        return Err("Proxy request line is malformed.".into());
    }

    // AnimeGO uses DNS hostnames. Reject IP literals and malformed authorities
    // so this loopback proxy cannot be used to tunnel into private networks.
    let (hostname, port_text) = authority
        .rsplit_once(':')
        .ok_or_else(|| "Proxy destination must include a port.".to_string())?;
    let hostname = hostname.trim_end_matches('.').to_ascii_lowercase();
    let port = port_text
        .parse::<u16>()
        .map_err(|_| "Proxy destination port is invalid.".to_string())?;

    if port != 443
        || hostname.is_empty()
        || hostname.len() > 253
        || hostname.parse::<IpAddr>().is_ok()
        || !hostname
            .split('.')
            .all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            })
        || hostname == "localhost"
        || hostname.ends_with(".localhost")
        || hostname.ends_with(".local")
        || hostname.starts_with('.')
        || hostname.ends_with('.')
        || hostname.contains("..")
    {
        return Err("Proxy destination is not an allowed public HTTPS hostname.".into());
    }

    Ok((hostname, port))
}

async fn write_proxy_error(stream: &mut TcpStream, status: &str) -> Result<(), String> {
    let response = format!(
        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
    );
    stream
        .write_all(response.as_bytes())
        .await
        .map_err(|error| format!("Could not return proxy error response: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_https_connect_requests_to_hostnames() {
        let request = b"CONNECT animego.me:443 HTTP/1.1\r\nHost: animego.me:443\r\n\r\n";
        assert_eq!(
            parse_connect_target(request).unwrap(),
            ("animego.me".to_string(), 443)
        );
    }

    #[test]
    fn rejects_non_connect_and_non_https_destinations() {
        assert!(parse_connect_target(b"GET https://animego.me/ HTTP/1.1\r\n\r\n").is_err());
        assert!(parse_connect_target(b"CONNECT animego.me:80 HTTP/1.1\r\n\r\n").is_err());
    }

    #[test]
    fn rejects_ip_literals_and_local_hostnames() {
        assert!(parse_connect_target(b"CONNECT 127.0.0.1:443 HTTP/1.1\r\n\r\n").is_err());
        assert!(parse_connect_target(b"CONNECT localhost:443 HTTP/1.1\r\n\r\n").is_err());
        assert!(parse_connect_target(b"CONNECT router.local:443 HTTP/1.1\r\n\r\n").is_err());
    }

    #[test]
    fn rejects_malformed_authorities() {
        assert!(parse_connect_target(b"CONNECT animego..me:443 HTTP/1.1\r\n\r\n").is_err());
        assert!(parse_connect_target(b"CONNECT -animego.me:443 HTTP/1.1\r\n\r\n").is_err());
        assert!(parse_connect_target(b"CONNECT animego.me HTTP/1.1\r\n\r\n").is_err());
        assert!(parse_connect_target(b"CONNECT animego.me:abc HTTP/1.1\r\n\r\n").is_err());
    }
}
