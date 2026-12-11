use std::{
    net::{IpAddr, SocketAddr, TcpListener as StdTcpListener},
    sync::{mpsc, OnceLock},
    time::Duration,
};
use tokio::{
    io::{copy_bidirectional, AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

const MAX_PROXY_HEADER_BYTES: usize = 16 * 1024;
const CONNECT_ESTABLISHED: &[u8] = b"HTTP/1.1 200 Connection Established\r\nProxy-Agent: MidoAnimeSync\r\n\r\n";

static PROXY_URL: OnceLock<Result<String, String>> = OnceLock::new();

/// Starts the loopback proxy before Tauri creates its first WebView2 environment.
///
/// The proxy argument is applied process-wide so every WebView2 instance uses
/// identical environment options. This avoids WebView2 data-directory conflicts
/// and preserves the existing shared cookie/profile store.
pub fn initialize_before_webview() -> Result<reqwest::Url, String> {
    let proxy_url = PROXY_URL.get_or_init(start_inner).clone()?;
    reqwest::Url::parse(&proxy_url)
        .map_err(|_| "Could not construct the local AnimeGO proxy URL.".to_string())
}

fn start_inner() -> Result<String, String> {
    let listener = StdTcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .map_err(|error| format!("Could not start the local AnimeGO network proxy: {error}"))?;
    listener
        .set_nonblocking(true)
        .map_err(|error| format!("Could not configure the local AnimeGO proxy: {error}"))?;
    let local_address = listener
        .local_addr()
        .map_err(|error| format!("Could not inspect the local AnimeGO proxy: {error}"))?;
    let proxy_url = format!("http://{local_address}");

    let (ready_sender, ready_receiver) = mpsc::sync_channel(1);
    std::thread::Builder::new()
        .name("mido-webview-secure-dns-proxy".to_string())
        .spawn(move || {
            let runtime = match tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            {
                Ok(runtime) => runtime,
                Err(error) => {
                    let _ = ready_sender.send(Err(format!("Proxy runtime failed: {error}")));
                    log::error!(
                        target: "mido::animego::webview_proxy",
                        "Could not start proxy runtime: {error}"
                    );
                    return;
                }
            };

            runtime.block_on(async move {
                let listener = match TcpListener::from_std(listener) {
                    Ok(listener) => listener,
                    Err(error) => {
                        let _ = ready_sender.send(Err(format!("Proxy listener failed: {error}")));
                        log::error!(
                            target: "mido::animego::webview_proxy",
                            "Could not activate local proxy listener: {error}"
                        );
                        return;
                    }
                };
                let _ = ready_sender.send(Ok(()));

                loop {
                    match listener.accept().await {
                        Ok((stream, peer)) => {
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
        })
        .map_err(|error| format!("Could not launch the local AnimeGO proxy thread: {error}"))?;

    ready_receiver
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "The local AnimeGO proxy did not become ready in time.".to_string())??;

    Ok(proxy_url)
}

async fn handle_connection(mut client: TcpStream) -> Result<(), String> {
    let header = match timeout(Duration::from_secs(10), read_header(&mut client)).await {
        Ok(Ok(header)) => header,
        Ok(Err(error)) => {
            let _ = write_proxy_error(&mut client, "400 Bad Request").await;
            return Err(error);
        }
        Err(_) => {
            let _ = write_proxy_error(&mut client, "408 Request Timeout").await;
            return Err("Proxy request header timed out.".into());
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
