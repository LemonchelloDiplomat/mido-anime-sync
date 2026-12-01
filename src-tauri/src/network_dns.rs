use reqwest::dns::{Name, Resolve, Resolving};
use serde::Deserialize;
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum DnsProvider { Cloudflare, Google }
impl DnsProvider {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "cloudflare" => Ok(Self::Cloudflare),
            "google" => Ok(Self::Google),
            _ => Err("Unsupported DNS provider.".to_string()),
        }
    }
    fn key(self) -> &'static str {
        match self { Self::Cloudflare => "cloudflare", Self::Google => "google" }
    }
    fn endpoint(self) -> (&'static str, &'static str, [SocketAddr; 2]) {
        match self {
            Self::Cloudflare => ("cloudflare-dns.com", "https://cloudflare-dns.com/dns-query", [
                SocketAddr::new(IpAddr::V4(Ipv4Addr::new(1,1,1,1)),443),
                SocketAddr::new(IpAddr::V4(Ipv4Addr::new(1,0,0,1)),443),
            ]),
            Self::Google => ("dns.google", "https://dns.google/resolve", [
                SocketAddr::new(IpAddr::V4(Ipv4Addr::new(8,8,8,8)),443),
                SocketAddr::new(IpAddr::V4(Ipv4Addr::new(8,8,4,4)),443),
            ]),
        }
    }
}
static ACTIVE_DNS_PROVIDER: OnceLock<RwLock<DnsProvider>> = OnceLock::new();
static DNS_RESOLVERS: OnceLock<Mutex<HashMap<DnsProvider, Arc<DnsOverHttpsResolver>>>> = OnceLock::new();
fn active_provider() -> DnsProvider {
    *ACTIVE_DNS_PROVIDER.get_or_init(|| RwLock::new(DnsProvider::Cloudflare))
        .read().unwrap_or_else(|poisoned| poisoned.into_inner())
}
#[tauri::command]
pub fn network_dns_set(provider: String) -> Result<String, String> {
    let provider = DnsProvider::parse(&provider)?;
    *ACTIVE_DNS_PROVIDER.get_or_init(|| RwLock::new(DnsProvider::Cloudflare))
        .write().unwrap_or_else(|poisoned| poisoned.into_inner()) = provider;
    Ok(provider.key().to_string())
}
pub fn apply_client_dns(builder: reqwest::ClientBuilder) -> Result<reqwest::ClientBuilder, String> {
    let provider = active_provider();
    let mut resolvers = DNS_RESOLVERS.get_or_init(|| Mutex::new(HashMap::new()))
        .lock().unwrap_or_else(|poisoned| poisoned.into_inner());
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
struct CachedDnsEntry { addresses: Vec<IpAddr>, expires_at: Instant }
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
        let (bootstrap_host, endpoint, bootstrap_addresses) = provider.endpoint();
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(bootstrap_host, &bootstrap_addresses)
            .build().map_err(|_| "Secure DNS client could not start.".to_string())?;
        Ok(Self { client, endpoint, cache: Arc::new(Mutex::new(HashMap::new())) })
    }
    async fn query_record_type(&self, hostname: &str, record_type: &'static str) -> Result<(Vec<IpAddr>, u64), String> {
        let response = tokio::time::timeout(Duration::from_secs(8), async {
            let response = self.client.get(self.endpoint)
                .query(&[("name", hostname), ("type", record_type)])
                .header("accept", "application/dns-json")
                .send().await.map_err(|_| "Secure DNS request failed.".to_string())?
                .error_for_status().map_err(|_| "Secure DNS server returned an HTTP error.".to_string())?;
            response.json::<DnsJsonResponse>().await
                .map_err(|_| "Secure DNS server returned an invalid response.".to_string())
        }).await.map_err(|_| "Secure DNS request timed out.".to_string())??;
        let expected_type = if record_type == "A" { 1 } else { 28 };
        let mut addresses = Vec::new();
        let mut ttl = 3600_u64;
        for answer in response.answers {
            if answer.record_type != expected_type { continue; }
            if let Ok(address) = answer.data.parse::<IpAddr>() {
                if !addresses.contains(&address) { addresses.push(address); }
                ttl = ttl.min(answer.ttl.max(15));
            }
        }
        Ok((addresses, ttl))
    }
    async fn lookup_ips(&self, hostname: &str) -> Result<Vec<IpAddr>, String> {
        if let Some(cached) = self.cache.lock().unwrap_or_else(|p| p.into_inner()).get(hostname) {
            if cached.expires_at > Instant::now() { return Ok(cached.addresses.clone()); }
        }
        let mut addresses = Vec::new();
        let mut minimum_ttl = 3600_u64;
        let mut successful_queries = 0_u8;
        for record_type in ["A", "AAAA"] {
            if let Ok((resolved, ttl)) = self.query_record_type(hostname, record_type).await {
                successful_queries += 1;
                minimum_ttl = minimum_ttl.min(ttl);
                for address in resolved {
                    if !addresses.contains(&address) { addresses.push(address); }
                }
            }
        }
        if addresses.is_empty() {
            return Err(if successful_queries == 0 {
                "Selected secure DNS server is unreachable or returned an invalid response.".to_string()
            } else {
                "Selected secure DNS server returned no IP addresses for this host.".to_string()
            });
        }
        self.cache.lock().unwrap_or_else(|p| p.into_inner()).insert(hostname.to_string(), CachedDnsEntry {
            addresses: addresses.clone(),
            expires_at: Instant::now() + Duration::from_secs(minimum_ttl.clamp(15,3600)),
        });
        Ok(addresses)
    }
}
impl Resolve for DnsOverHttpsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let hostname = name.as_str().trim_end_matches('.').to_string();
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
                Box::new(std::io::Error::new(std::io::ErrorKind::Other,message))
                    as Box<dyn std::error::Error + Send + Sync>
            })?;
            let socket_addresses = addresses.into_iter().map(|address| SocketAddr::new(address,0));
            Ok(Box::new(socket_addresses) as reqwest::dns::Addrs)
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_supported_dns_providers() {
        assert_eq!(DnsProvider::parse("cloudflare").unwrap(),DnsProvider::Cloudflare);
        assert_eq!(DnsProvider::parse("google").unwrap(),DnsProvider::Google);
        assert!(DnsProvider::parse("system").is_err());
        assert!(DnsProvider::parse("custom").is_err());
    }
    #[test]
    fn exposes_expected_secure_dns_bootstrap_addresses() {
        let (_,_,cf)=DnsProvider::Cloudflare.endpoint();
        assert_eq!(cf[0].ip(),IpAddr::V4(Ipv4Addr::new(1,1,1,1)));
        assert_eq!(cf[1].ip(),IpAddr::V4(Ipv4Addr::new(1,0,0,1)));
        let (_,_,google)=DnsProvider::Google.endpoint();
        assert_eq!(google[0].ip(),IpAddr::V4(Ipv4Addr::new(8,8,8,8)));
        assert_eq!(google[1].ip(),IpAddr::V4(Ipv4Addr::new(8,8,4,4)));
    }
}
