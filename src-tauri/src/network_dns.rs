use reqwest::dns::{Name, Resolve, Resolving};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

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
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum ProxyMode { System, Direct }
impl ProxyMode {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "system" => Ok(Self::System),
            "direct" => Ok(Self::Direct),
            _ => Err("Unsupported proxy mode. Use 'system' or 'direct'.".to_string()),
        }
    }
    fn key(self) -> &'static str {
        match self { Self::System => "system", Self::Direct => "direct" }
    }
}
static ACTIVE_DNS_PROVIDER: OnceLock<RwLock<DnsProvider>> = OnceLock::new();
static ACTIVE_PROXY_MODE: OnceLock<RwLock<ProxyMode>> = OnceLock::new();
static DNS_RESOLVERS: OnceLock<Mutex<HashMap<(DnsProvider, ProxyMode), Arc<DnsOverHttpsResolver>>>> = OnceLock::new();
static NETWORK_LOGS: OnceLock<Mutex<VecDeque<NetworkLogEntry>>> = OnceLock::new();
const MAX_NETWORK_LOGS: usize = 250;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkLogEntry {
    timestamp: u64,
    level: String,
    area: String,
    message: String,
}
fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}
pub fn record_network_log(level: &str, area: &str, message: impl Into<String>) {
    let entry = NetworkLogEntry {
        timestamp: now_ms(),
        level: level.to_string(),
        area: area.to_string(),
        message: message.into(),
    };
    let mut logs = NETWORK_LOGS.get_or_init(|| Mutex::new(VecDeque::new()))
        .lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if logs.len() >= MAX_NETWORK_LOGS { logs.pop_front(); }
    logs.push_back(entry);
}
#[tauri::command]
pub fn network_logs_get() -> Vec<NetworkLogEntry> {
    NETWORK_LOGS.get_or_init(|| Mutex::new(VecDeque::new()))
        .lock().unwrap_or_else(|poisoned| poisoned.into_inner())
        .iter().cloned().collect()
}
#[tauri::command]
pub fn network_logs_clear() -> usize {
    let mut logs = NETWORK_LOGS.get_or_init(|| Mutex::new(VecDeque::new()))
        .lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let count = logs.len();
    logs.clear();
    count
}
fn active_provider() -> DnsProvider {
    *ACTIVE_DNS_PROVIDER.get_or_init(|| RwLock::new(DnsProvider::Cloudflare))
        .read().unwrap_or_else(|poisoned| poisoned.into_inner())
}
fn active_proxy_mode() -> ProxyMode {
    *ACTIVE_PROXY_MODE.get_or_init(|| RwLock::new(ProxyMode::System))
        .read().unwrap_or_else(|poisoned| poisoned.into_inner())
}
#[tauri::command]
pub fn network_dns_set(provider: String) -> Result<String, String> {
    let provider = DnsProvider::parse(&provider)?;
    let changed = {
        let mut active = ACTIVE_DNS_PROVIDER.get_or_init(|| RwLock::new(DnsProvider::Cloudflare))
            .write().unwrap_or_else(|poisoned| poisoned.into_inner());
        let changed = *active != provider;
        *active = provider;
        changed
    };
    if changed {
        record_network_log("info", "dns", format!("DNS provider changed to: {}", provider.key()));
    }
    Ok(provider.key().to_string())
}
#[tauri::command]
pub fn network_proxy_set(mode: String) -> Result<String, String> {
    let mode = ProxyMode::parse(&mode)?;
    let changed = {
        let mut active = ACTIVE_PROXY_MODE.get_or_init(|| RwLock::new(ProxyMode::System))
            .write().unwrap_or_else(|poisoned| poisoned.into_inner());
        let changed = *active != mode;
        *active = mode;
        changed
    };
    if changed {
        record_network_log("info", "proxy", format!("Proxy mode changed to: {}", mode.key()));
    }
    Ok(mode.key().to_string())
}
pub fn apply_client_dns(builder: reqwest::ClientBuilder) -> Result<reqwest::ClientBuilder, String> {
    let provider = active_provider();
    let proxy_mode = active_proxy_mode();
    let mut resolvers = DNS_RESOLVERS.get_or_init(|| Mutex::new(HashMap::new()))
        .lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let resolver_key = (provider, proxy_mode);
    let resolver = if let Some(resolver) = resolvers.get(&resolver_key) {
        resolver.clone()
    } else {
        let resolver = Arc::new(DnsOverHttpsResolver::new(provider)?);
        resolvers.insert(resolver_key, resolver.clone());
        resolver
    };
    let builder = builder.dns_resolver(resolver);
    Ok(match proxy_mode {
        ProxyMode::System => builder,
        ProxyMode::Direct => builder.no_proxy(),
    })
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
        let mut builder = reqwest::Client::builder()
            .timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .resolve_to_addrs(bootstrap_host, &bootstrap_addresses);
        if active_proxy_mode() == ProxyMode::Direct { builder = builder.no_proxy(); }
        let client = builder.build().map_err(|error| {
            let detail = error.without_url().to_string();
            record_network_log("error", "dns", format!("Could not initialize DoH client: {detail}"));
            format!("Secure DNS client could not start: {detail}")
        })?;
        Ok(Self { client, endpoint, cache: Arc::new(Mutex::new(HashMap::new())) })
    }
    async fn query_record_type(&self, hostname: &str, record_type: &'static str) -> Result<(Vec<IpAddr>, u64), String> {
        let started = Instant::now();
        let result = tokio::time::timeout(Duration::from_secs(4), async {
            let response = self.client.get(self.endpoint)
                .query(&[("name", hostname), ("type", record_type)])
                .header("accept", "application/dns-json")
                .send().await.map_err(|error| format!("DoH transport error: {}", error.without_url()))?
                .error_for_status().map_err(|error| format!("DoH HTTP error: {}", error.without_url()))?;
            response.json::<DnsJsonResponse>().await
                .map_err(|error| format!("DoH response parse error: {}", error.without_url()))
        }).await;
        let result = match result {
            Ok(result) => result,
            Err(_) => {
                let error = "DoH request timed out after 4 seconds.".to_string();
                record_network_log("warn", "dns", format!("{hostname} {record_type}: {error} ({} ms)", started.elapsed().as_millis()));
                return Err(error);
            }
        };
        let response = match result {
            Ok(response) => response,
            Err(error) => {
                record_network_log("warn", "dns", format!("{hostname} {record_type}: {error} ({} ms)", started.elapsed().as_millis()));
                return Err(error);
            }
        };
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
        record_network_log("debug", "dns", format!("{hostname} {record_type}: {} address(es), {} ms", addresses.len(), started.elapsed().as_millis()));
        Ok((addresses, ttl))
    }
    async fn lookup_ips(&self, hostname: &str) -> Result<Vec<IpAddr>, String> {
        if let Some(cached) = self.cache.lock().unwrap_or_else(|p| p.into_inner()).get(hostname) {
            if cached.expires_at > Instant::now() {
                record_network_log("debug", "dns", format!("{hostname}: cache hit ({} address(es))", cached.addresses.len()));
                return Ok(cached.addresses.clone());
            }
        }
        let mut addresses = Vec::new();
        let mut minimum_ttl = 3600_u64;
        let mut successful_queries = 0_u8;
        let (ipv4_result, ipv6_result) = tokio::join!(
            self.query_record_type(hostname, "A"),
            self.query_record_type(hostname, "AAAA"),
        );
        for result in [ipv4_result, ipv6_result] {
            if let Ok((resolved, ttl)) = result {
                successful_queries += 1;
                minimum_ttl = minimum_ttl.min(ttl);
                for address in resolved {
                    if !addresses.contains(&address) { addresses.push(address); }
                }
            }
        }
        if addresses.is_empty() {
            let error = if successful_queries == 0 {
                "Selected secure DNS server is unreachable or returned an invalid response."
            } else {
                "Selected secure DNS server returned no IP addresses for this host."
            };
            record_network_log("error", "dns", format!("{hostname}: {error}"));
            return Err(error.to_string());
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
    fn accepts_only_supported_proxy_modes() {
        assert_eq!(ProxyMode::parse("system").unwrap(), ProxyMode::System);
        assert_eq!(ProxyMode::parse("direct").unwrap(), ProxyMode::Direct);
        assert!(ProxyMode::parse("custom").is_err());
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
