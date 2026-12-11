use reqwest::dns::{Name, Resolve, Resolving};
use serde::Deserialize;
use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex, OnceLock, RwLock},
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum DnsProvider {
    System,
    Cloudflare,
    Google,
}

impl DnsProvider {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "system" => Ok(Self::System),
            "cloudflare" => Ok(Self::Cloudflare),
            "google" => Ok(Self::Google),
            _ => Err("Unsupported DNS provider.".to_string()),
        }
    }

    fn key(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Cloudflare => "cloudflare",
            Self::Google => "google",
        }
    }

    fn endpoint(self) -> Option<(&'static str, &'static str, [SocketAddr; 2])> {
        match self {
            Self::System => None,
            Self::Cloudflare => Some((
                "cloudflare-dns.com",
                "https://cloudflare-dns.com/dns-query",
                [
                    SocketAddr::new(IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1)), 443),
                    SocketAddr::new(IpAddr::V4(Ipv4Addr::new(1, 0, 0, 1)), 443),
                ],
            )),
            Self::Google => Some((
                "dns.google",
                "https://dns.google/resolve",
                [
                    SocketAddr::new(IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8)), 443),
                    SocketAddr::new(IpAddr::V4(Ipv4Addr::new(8, 8, 4, 4)), 443),
                ],
            )),
        }
    }
}

static ACTIVE_DNS_PROVIDER: OnceLock<RwLock<DnsProvider>> = OnceLock::new();
static DNS_RESOLVERS: OnceLock<Mutex<HashMap<DnsProvider, Arc<DnsOverHttpsResolver>>>> = OnceLock::new();

fn active_provider() -> DnsProvider {
    *ACTIVE_DNS_PROVIDER
        .get_or_init(|| RwLock::new(DnsProvider::System))
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn active_provider_key() -> &'static str {
    active_provider().key()
}

#[tauri::command]
pub fn network_dns_set(provider: String) -> Result<String, String> {
    let provider = DnsProvider::parse(&provider)?;
    let mut active = ACTIVE_DNS_PROVIDER
        .get_or_init(|| RwLock::new(DnsProvider::System))
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let changed = *active != provider;
    *active = provider;
    drop(active);

    if changed {
        log::info!(
            target: "mido::network::dns",
            "Native DNS provider changed to {}",
            provider.key()
        );
    }
    Ok(provider.key().to_string())
}

/// Resolves a WebView CONNECT destination using the currently selected DNS provider.
///
/// The local proxy calls this for each new tunnel, so changing System / Cloudflare /
/// Google in settings takes effect without recreating the authenticated WebView.
pub async fn resolve_host_addresses(hostname: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
    if port != 443 || hostname.is_empty() || hostname.len() > 253 {
        return Err("The WebView proxy accepts only public HTTPS destinations.".to_string());
    }

    let provider = active_provider();
    let addresses = if provider == DnsProvider::System {
        tokio::net::lookup_host((hostname, port))
            .await
            .map_err(|error| format!("System DNS lookup failed: {error}"))?
            .collect::<Vec<_>>()
    } else {
        let resolver = {
            let resolvers = DNS_RESOLVERS.get_or_init(|| Mutex::new(HashMap::new()));
            let mut resolvers = resolvers
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(resolver) = resolvers.get(&provider) {
                resolver.clone()
            } else {
                let resolver = Arc::new(DnsOverHttpsResolver::new(provider)?);
                resolvers.insert(provider, resolver.clone());
                resolver
            }
        };

        resolver
            .lookup_ips(hostname)
            .await?
            .into_iter()
            .map(|address| SocketAddr::new(address, port))
            .collect::<Vec<_>>()
    };

    let public_addresses = addresses
        .into_iter()
        .filter(|address| is_public_unicast(address.ip()))
        .collect::<Vec<_>>();

    if public_addresses.is_empty() {
        return Err(format!(
            "The selected DNS provider returned no usable public address for {hostname}."
        ));
    }

    Ok(public_addresses)
}

fn is_public_unicast(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => {
            let octets = address.octets();
            let first = octets[0];
            let second = octets[1];

            !(first == 0
                || first == 10
                || first == 127
                || first >= 224
                || (first == 100 && (64..=127).contains(&second))
                || (first == 169 && second == 254)
                || (first == 172 && (16..=31).contains(&second))
                || (first == 192 && (second == 0 || second == 168))
                || (first == 198 && (second == 18 || second == 19 || second == 51))
                || (first == 203 && second == 0 && octets[2] == 113))
        }
        IpAddr::V6(address) => {
            if let Some(mapped) = address.to_ipv4_mapped() {
                return is_public_unicast(IpAddr::V4(mapped));
            }
            let segments = address.segments();
            !(address.is_unspecified()
                || address.is_loopback()
                || address.is_multicast()
                || address.is_unique_local()
                || address.is_unicast_link_local()
                || (segments[0] == 0x2001 && segments[1] == 0x0db8))
        }
    }
}

/// Applies the explicitly selected resolver to a new native HTTP client.
/// System DNS remains the default and is never bypassed unless the user selects
/// Cloudflare or Google in application settings.
pub fn apply_client_dns(
    builder: reqwest::ClientBuilder,
) -> Result<reqwest::ClientBuilder, String> {
    let provider = active_provider();
    if provider == DnsProvider::System {
        return Ok(builder);
    }

    let resolvers = DNS_RESOLVERS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut resolvers = resolvers
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    let resolver = if let Some(resolver) = resolvers.get(&provider) {
        resolver.clone()
    } else {
        let resolver = Arc::new(DnsOverHttpsResolver::new(provider)?);
        resolvers.insert(provider, resolver.clone());
        resolver
    };

    Ok(builder.dns_resolver(resolver))
}

#[derive(Clone)]
struct DnsOverHttpsResolver {
    client: reqwest::Client,
    endpoint: &'static str,
    cache: Arc<Mutex<HashMap<String, CachedDnsEntry>>>,
}

struct CachedDnsEntry {
    addresses: Vec<IpAddr>,
    expires_at: Instant,
}

#[derive(Deserialize)]
struct DnsJsonResponse {
    #[serde(rename = "Answer", default)]
    answers: Vec<DnsJsonAnswer>,
}

#[derive(Deserialize)]
struct DnsJsonAnswer {
    #[serde(rename = "type")]
    record_type: u8,
    data: String,
    #[serde(default)]
    ttl: u64,
}

impl DnsOverHttpsResolver {
    fn new(provider: DnsProvider) -> Result<Self, String> {
        let (bootstrap_host, endpoint, bootstrap_addresses) = provider
            .endpoint()
            .ok_or_else(|| "System DNS does not require a DoH resolver.".to_string())?;

        // Pin the DoH endpoint to its published bootstrap IPs so resolving the
        // resolver itself never loops back through the selected/system DNS.
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(bootstrap_host, &bootstrap_addresses)
            .build()
            .map_err(|error| {
                let detail = error.without_url().to_string();
                log::error!(
                    target: "mido::network::dns",
                    "Could not initialize selected secure DNS client: {detail}"
                );
                format!("Secure DNS client could not start: {detail}")
            })?;

        Ok(Self {
            client,
            endpoint,
            cache: Arc::new(Mutex::new(HashMap::new())),
        })
    }

    async fn query_record_type(
        &self,
        hostname: &str,
        record_type: &'static str,
    ) -> Result<(Vec<IpAddr>, u64), String> {
        let started = Instant::now();
        let request = async {
            let response = self
                .client
                .get(self.endpoint)
                .query(&[("name", hostname), ("type", record_type)])
                .header("accept", "application/dns-json")
                .send()
                .await
                .map_err(|error| format!("DoH transport error: {}", error.without_url()))?
                .error_for_status()
                .map_err(|error| format!("DoH HTTP error: {}", error.without_url()))?;

            response
                .json::<DnsJsonResponse>()
                .await
                .map_err(|error| format!("DoH response parse error: {}", error.without_url()))
        };

        let response = match tokio::time::timeout(Duration::from_secs(5), request).await {
            Ok(Ok(response)) => response,
            Ok(Err(error)) => {
                log::warn!(
                    target: "mido::network::dns",
                    "{hostname} {record_type} lookup failed: {error} ({} ms)",
                    started.elapsed().as_millis()
                );
                return Err(error);
            }
            Err(_) => {
                let error = "DoH request timed out after 5 seconds.".to_string();
                log::warn!(
                    target: "mido::network::dns",
                    "{hostname} {record_type} lookup failed: {error}"
                );
                return Err(error);
            }
        };

        let expected_type = if record_type == "A" { 1 } else { 28 };
        let mut addresses = Vec::new();
        let mut ttl = 3600_u64;

        for answer in response.answers {
            if answer.record_type != expected_type {
                continue;
            }
            if let Ok(address) = answer.data.parse::<IpAddr>() {
                // A wildcard sink address is a filtering response, not a
                // usable destination. Never treat 0.0.0.0 or :: as success.
                if address.is_unspecified() || address.is_loopback() {
                    continue;
                }
                if !addresses.contains(&address) {
                    addresses.push(address);
                }
                ttl = ttl.min(answer.ttl.max(15));
            }
        }

        log::debug!(
            target: "mido::network::dns",
            "{hostname} {record_type}: {} usable address(es), {} ms",
            addresses.len(),
            started.elapsed().as_millis()
        );
        Ok((addresses, ttl))
    }

    async fn lookup_ips(&self, hostname: &str) -> Result<Vec<IpAddr>, String> {
        if let Some(cached) = self
            .cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(hostname)
        {
            if cached.expires_at > Instant::now() {
                return Ok(cached.addresses.clone());
            }
        }

        let (ipv4_result, ipv6_result) = tokio::join!(
            self.query_record_type(hostname, "A"),
            self.query_record_type(hostname, "AAAA"),
        );

        let mut addresses = Vec::new();
        let mut minimum_ttl = 3600_u64;
        let mut successful_queries = 0_u8;

        for result in [ipv4_result, ipv6_result] {
            if let Ok((resolved, ttl)) = result {
                successful_queries += 1;
                minimum_ttl = minimum_ttl.min(ttl);
                for address in resolved {
                    if !addresses.contains(&address) {
                        addresses.push(address);
                    }
                }
            }
        }

        if addresses.is_empty() {
            let error = if successful_queries == 0 {
                "Selected secure DNS server is unreachable or returned an invalid response."
            } else {
                "Selected secure DNS server returned no usable IP addresses for this host."
            };
            log::error!(
                target: "mido::network::dns",
                "{hostname}: {error}"
            );
            return Err(error.to_string());
        }

        self.cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(
                hostname.to_string(),
                CachedDnsEntry {
                    addresses: addresses.clone(),
                    expires_at: Instant::now() + Duration::from_secs(minimum_ttl.clamp(15, 3600)),
                },
            );

        Ok(addresses)
    }
}

impl Resolve for DnsOverHttpsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let hostname = name.as_str().trim_end_matches('.').to_ascii_lowercase();
        if let Ok(address) = hostname.parse::<IpAddr>() {
            let addresses: reqwest::dns::Addrs =
                Box::new(std::iter::once(SocketAddr::new(address, 0)));
            return Box::pin(async move {
                Ok::<reqwest::dns::Addrs, Box<dyn std::error::Error + Send + Sync>>(addresses)
            });
        }

        let resolver = self.clone();
        Box::pin(async move {
            let addresses = resolver.lookup_ips(&hostname).await.map_err(|message| {
                Box::new(std::io::Error::new(std::io::ErrorKind::Other, message))
                    as Box<dyn std::error::Error + Send + Sync>
            })?;
            let socket_addresses =
                addresses.into_iter().map(|address| SocketAddr::new(address, 0));
            Ok(Box::new(socket_addresses) as reqwest::dns::Addrs)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_dns_is_the_safe_default_and_supported_choice() {
        assert_eq!(DnsProvider::parse("system").unwrap(), DnsProvider::System);
        assert_eq!(DnsProvider::System.key(), "system");
    }

    #[test]
    fn accepts_only_supported_secure_dns_providers() {
        assert_eq!(DnsProvider::parse("cloudflare").unwrap(), DnsProvider::Cloudflare);
        assert_eq!(DnsProvider::parse("google").unwrap(), DnsProvider::Google);
        assert!(DnsProvider::parse("custom").is_err());
    }

    #[test]
    fn proxy_destination_filter_rejects_non_public_addresses() {
        assert!(!is_public_unicast("127.0.0.1".parse().unwrap()));
        assert!(!is_public_unicast("10.0.0.1".parse().unwrap()));
        assert!(!is_public_unicast("192.168.1.1".parse().unwrap()));
        assert!(!is_public_unicast("169.254.1.1".parse().unwrap()));
        assert!(!is_public_unicast("::1".parse().unwrap()));
        assert!(!is_public_unicast("::ffff:127.0.0.1".parse().unwrap()));
        assert!(is_public_unicast("1.1.1.1".parse().unwrap()));
        assert!(is_public_unicast("2606:4700:4700::1111".parse().unwrap()));
    }

    #[test]
    fn exposes_pinned_bootstrap_addresses_for_secure_dns() {
        let (_, _, cloudflare) = DnsProvider::Cloudflare.endpoint().unwrap();
        assert_eq!(cloudflare[0].ip(), IpAddr::V4(Ipv4Addr::new(1, 1, 1, 1)));
        assert_eq!(cloudflare[1].ip(), IpAddr::V4(Ipv4Addr::new(1, 0, 0, 1)));

        let (_, _, google) = DnsProvider::Google.endpoint().unwrap();
        assert_eq!(google[0].ip(), IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8)));
        assert_eq!(google[1].ip(), IpAddr::V4(Ipv4Addr::new(8, 8, 4, 4)));
        assert!(DnsProvider::System.endpoint().is_none());
    }
}
