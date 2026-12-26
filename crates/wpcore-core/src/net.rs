//! Rede local simétrica (P2P): cada instância anuncia, descobre, pareia e
//! também atende. Não existe "cliente" nem "servidor" separados — todos são
//! pares. O pareamento usa senha opcional e permissão de leitura ou leitura+escrita.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, UdpSocket};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::util;

pub const DISCOVERY_PORT: u16 = 47820;
const PEER_TTL: Duration = Duration::from_secs(15);

pub fn sha256_hex(data: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(data);
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

pub fn local_ipv4s() -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(list) = if_addrs::get_if_addrs() {
        for iface in list {
            if let if_addrs::IfAddr::V4(v4) = iface.addr {
                if !v4.ip.is_loopback() {
                    out.push(v4.ip.to_string());
                }
            }
        }
    }
    out
}

/// IPv4 da interface usada para alcançar a internet/rede local (rota padrão).
pub fn primary_local_ipv4() -> String {
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(SocketAddr::V4(addr)) = sock.local_addr() {
                if !addr.ip().is_loopback() {
                    return addr.ip().to_string();
                }
            }
        }
    }
    local_ipv4s().into_iter().next().unwrap_or_default()
}

/// Nome do computador (ex.: "Gamer").
pub fn local_hostname() -> String {
    let raw = std::fs::read_to_string("/etc/hostname")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| std::env::var("HOSTNAME").ok())
        .unwrap_or_default();
    raw.split_whitespace().next().unwrap_or("").to_string()
}

/// Nome mDNS/Avahi do PC (ex.: "gamer.local"), estável mesmo se o IP mudar.
pub fn mdns_hostname() -> String {
    let host = local_hostname().to_lowercase();
    let clean: String = host
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '-' })
        .collect();
    let clean = clean.trim_matches('-').to_string();
    if clean.is_empty() {
        String::new()
    } else {
        format!("{clean}.local")
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub version: String,
    pub password_required: bool,
    pub allow_write: bool,
    pub last_seen: u64,
    pub same_device: bool,
    pub paired: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Announce {
    app: String,
    #[serde(rename = "type")]
    kind: String,
    id: String,
    name: String,
    port: u16,
    version: String,
    password_required: bool,
    allow_write: bool,
    #[serde(default)]
    ips: Vec<String>,
}

#[derive(Clone)]
pub struct Discovery {
    pub id: String,
    pub name: String,
    pub port: u16,
    pub password_required: bool,
    pub allow_write: bool,
    pub enabled: bool,
    inner: Arc<Mutex<HashMap<String, PeerEntry>>>,
}

struct PeerEntry {
    peer: Peer,
    seen: Instant,
}

impl Discovery {
    pub fn new(name: &str, port: u16, password_required: bool, allow_write: bool, enabled: bool) -> Self {
        Self {
            id: format!("{:016x}", rand_u64()),
            name: name.to_string(),
            port,
            password_required,
            allow_write,
            enabled,
            inner: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn update(&mut self, name: &str, password_required: bool, allow_write: bool) {
        self.name = name.to_string();
        self.password_required = password_required;
        self.allow_write = allow_write;
    }

    pub fn announce(&self) -> Announce {
        Announce {
            app: "wpcore-manager".into(),
            kind: "announce".into(),
            id: self.id.clone(),
            name: self.name.clone(),
            port: self.port,
            version: crate::APP_VERSION.into(),
            password_required: self.password_required,
            allow_write: self.allow_write,
            ips: local_ipv4s(),
        }
    }

    /// Inicia a thread de descoberta (broadcast UDP). Retorna erro apenas se
    /// não conseguir abrir o socket; a UI segue funcionando com IP manual.
    pub fn start(self) -> Result<(), String> {
        if !self.enabled {
            return Ok(());
        }
        let socket = UdpSocket::bind(("0.0.0.0", DISCOVERY_PORT))
            .or_else(|_| UdpSocket::bind(("0.0.0.0", 0)))
            .map_err(|e| format!("descoberta UDP: {e}"))?;
        let _ = socket.set_broadcast(true);
        let _ = socket.set_read_timeout(Some(Duration::from_millis(600)));
        let mut bound_port = socket.local_addr().map(|a| a.port()).unwrap_or(0);
        // Se outra instância já usa a porta fixa, usamos a porta livre mas
        // enviamos anúncios para a porta fixa (quem escuta continua recebendo).
        let _ = &mut bound_port;
        let targets = broadcast_targets();
        let shared = self.clone();
        std::thread::spawn(move || {
            let mut last_announce = Instant::now() - Duration::from_secs(10);
            let mut buf = [0u8; 4096];
            loop {
                if last_announce.elapsed() >= Duration::from_secs(3) {
                    let payload = serde_json::to_vec(&shared.announce()).unwrap_or_default();
                    for target in &targets {
                        let _ = socket.send_to(&payload, (target.as_str(), DISCOVERY_PORT));
                    }
                    let _ = socket.send_to(&payload, ("127.0.0.1", DISCOVERY_PORT));
                    last_announce = Instant::now();
                }
                match socket.recv_from(&mut buf) {
                    Ok((len, addr)) => {
                        let Ok(msg) = serde_json::from_slice::<Announce>(&buf[..len]) else {
                            continue;
                        };
                        if msg.app != "wpcore-manager" || msg.id == shared.id {
                            continue;
                        }
                        // Nunca pareia consigo mesmo: mesmo id ou IP local.
                        let same_device = local_ipv4s().iter().any(|ip| ip == &addr.ip().to_string())
                            || msg.ips.iter().any(|ip| local_ipv4s().contains(ip));
                        if same_device {
                            continue;
                        }
                        let host = addr.ip().to_string();
                        let mut map = shared.inner.lock().unwrap();
                        let old = map.get(&msg.id).map(|e| e.peer.clone());
                        let paired = old.as_ref().map(|p| p.paired).unwrap_or(false);
                        map.insert(
                            msg.id.clone(),
                            PeerEntry {
                                peer: Peer {
                                    id: msg.id,
                                    name: msg.name,
                                    host,
                                    port: msg.port,
                                    version: msg.version,
                                    password_required: msg.password_required,
                                    allow_write: msg.allow_write,
                                    last_seen: util::now_secs(),
                                    same_device: false,
                                    paired,
                                },
                                seen: Instant::now(),
                            },
                        );
                    }
                    Err(_) => {}
                }
            }
        });
        Ok(())
    }
}

fn rand_u64() -> u64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let pid = std::process::id() as u64;
    let mut x = nanos ^ (pid << 32) ^ 0x9E3779B97F4A7C15;
    x ^= x >> 33;
    x = x.wrapping_mul(0xff51afd7ed558ccd);
    x ^= x >> 33;
    x = x.wrapping_mul(0xc4ceb9fe1a85ec53);
    x ^ (x >> 33)
}

fn broadcast_targets() -> Vec<String> {
    let mut targets = vec!["255.255.255.255".to_string()];
    if let Ok(list) = if_addrs::get_if_addrs() {
        for iface in list {
            if let if_addrs::IfAddr::V4(v4) = iface.addr {
                if v4.ip.is_loopback() {
                    continue;
                }
                let ip = u32::from(v4.ip);
                let mask = u32::from(v4.netmask);
                let bcast = ip | !mask;
                targets.push(std::net::Ipv4Addr::from(bcast).to_string());
            }
        }
    }
    targets.sort();
    targets.dedup();
    targets
}

impl Discovery {
    pub fn list(&self, paired_ids: &[String], manual: &[Peer]) -> Vec<Peer> {
        let mut out: Vec<Peer> = Vec::new();
        {
            let mut map = self.inner.lock().unwrap();
            map.retain(|_, e| e.seen.elapsed() < PEER_TTL);
            for entry in map.values() {
                let mut peer = entry.peer.clone();
                peer.paired = paired_ids.contains(&peer.id);
                out.push(peer);
            }
        }
        for peer in manual {
            if !out.iter().any(|p| p.id == peer.id || p.host == peer.host) {
                let mut p = peer.clone();
                p.paired = paired_ids.contains(&p.id);
                out.push(p);
            }
        }
        out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        out
    }
}

// ---------------------------------------------------------------------------
// HTTP mínimo (cliente) para falar com outros pares
// ---------------------------------------------------------------------------

pub struct HttpResponse {
    pub status: u16,
    pub body: Vec<u8>,
}

impl HttpResponse {
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).to_string()
    }
    pub fn json(&self) -> Result<Value, String> {
        serde_json::from_slice(&self.body).map_err(|e| format!("resposta inválida: {e}"))
    }
}

fn open_stream(host: &str, port: u16, timeout: u64) -> Result<TcpStream, String> {
    let addr: SocketAddr = format!("{host}:{port}")
        .parse()
        .map_err(|e| format!("endereço inválido {host}:{port}: {e}"))?;
    let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(timeout))
        .map_err(|e| format!("não foi possível conectar em {host}:{port}: {e}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(60)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    Ok(stream)
}

pub fn http_request(
    host: &str,
    port: u16,
    method: &str,
    path: &str,
    password: Option<&str>,
    body: Option<&[u8]>,
) -> Result<HttpResponse, String> {
    let mut stream = open_stream(host, port, 4)?;
    let mut head = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\nAccept: */*\r\n"
    );
    if let Some(pass) = password {
        head.push_str(&format!("X-WPCore-Pass: {pass}\r\n"));
    }
    if let Some(body) = body {
        head.push_str(&format!(
            "Content-Type: application/octet-stream\r\nContent-Length: {}\r\n",
            body.len()
        ));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).map_err(|e| e.to_string())?;
    if let Some(body) = body {
        stream.write_all(body).map_err(|e| e.to_string())?;
    }
    read_response(&mut stream)
}

fn read_response(stream: &mut TcpStream) -> Result<HttpResponse, String> {
    let mut raw = Vec::new();
    let mut buf = [0u8; 16 * 1024];
    // Lê cabeçalhos.
    let header_end = loop {
        let n = stream.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("conexão encerrada antes da resposta".into());
        }
        raw.extend_from_slice(&buf[..n]);
        if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        if raw.len() > 256 * 1024 {
            return Err("cabeçalho de resposta muito grande".into());
        }
    };
    let head = String::from_utf8_lossy(&raw[..header_end]).to_string();
    let status = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or("resposta HTTP inválida")?;
    let mut body = raw[header_end + 4..].to_vec();
    let mut content_length: Option<usize> = None;
    let mut chunked = false;
    for line in head.lines().skip(1) {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_lowercase();
            let val = v.trim();
            if key == "content-length" {
                content_length = val.parse().ok();
            } else if key == "transfer-encoding" && val.to_lowercase().contains("chunked") {
                chunked = true;
            }
        }
    }
    if chunked {
        // Coleta o restante e decodifica chunked.
        loop {
            let n = stream.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&buf[..n]);
        }
        body = decode_chunked(&body);
    } else if let Some(len) = content_length {
        while body.len() < len {
            let n = stream.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&buf[..n]);
        }
        body.truncate(len);
    } else {
        loop {
            let n = stream.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&buf[..n]);
        }
    }
    Ok(HttpResponse { status, body })
}

fn decode_chunked(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < data.len() {
        let Some(rel) = data[i..].windows(2).position(|w| w == b"\r\n") else {
            break;
        };
        let size_str = String::from_utf8_lossy(&data[i..i + rel]);
        let size = usize::from_str_radix(size_str.trim().split(';').next().unwrap_or("0"), 16).unwrap_or(0);
        i += rel + 2;
        if size == 0 {
            break;
        }
        let end = (i + size).min(data.len());
        out.extend_from_slice(&data[i..end]);
        i = end + 2;
    }
    out
}

fn enc(value: &str) -> String {
    util::percent_encode(value)
}

pub fn peer_json_text(host: &str, port: u16, path: &str, password: Option<&str>) -> Result<Value, String> {
    let res = http_request(host, port, "GET", path, password, None)?;
    if res.status == 401 {
        return Err("senha incorreta".into());
    }
    if res.status >= 400 {
        return Err(format!("par respondeu {}: {}", res.status, res.text()));
    }
    res.json()
}

pub fn peer_info(host: &str, port: u16, password: Option<&str>) -> Result<Value, String> {
    peer_json_text(host, port, "/peer/info", password)
}

pub fn peer_list(host: &str, port: u16, password: Option<&str>, path: &str) -> Result<Value, String> {
    peer_json_text(host, port, &format!("/peer/list?path={}", enc(path)), password)
}

pub fn peer_mkdir(host: &str, port: u16, password: Option<&str>, path: &str) -> Result<Value, String> {
    let res = http_request(
        host,
        port,
        "POST",
        &format!("/peer/mkdir?path={}", enc(path)),
        password,
        Some(&[]),
    )?;
    if res.status >= 400 {
        return Err(res.text());
    }
    res.json()
}

pub fn peer_delete(host: &str, port: u16, password: Option<&str>, path: &str) -> Result<Value, String> {
    let res = http_request(
        host,
        port,
        "POST",
        &format!("/peer/delete?path={}", enc(path)),
        password,
        Some(&[]),
    )?;
    if res.status >= 400 {
        return Err(res.text());
    }
    res.json()
}

pub fn peer_rename(
    host: &str,
    port: u16,
    password: Option<&str>,
    path: &str,
    name: &str,
) -> Result<Value, String> {
    let res = http_request(
        host,
        port,
        "POST",
        &format!("/peer/rename?path={}&name={}", enc(path), enc(name)),
        password,
        Some(&[]),
    )?;
    if res.status >= 400 {
        return Err(res.text());
    }
    res.json()
}

/// Envia um arquivo local para um par (requer permissão de escrita).
pub fn peer_upload(
    host: &str,
    port: u16,
    password: Option<&str>,
    local: &Path,
    remote_path: &str,
) -> Result<Value, String> {
    let data = std::fs::read(local).map_err(|e| format!("{}: {e}", local.display()))?;
    let res = http_request(
        host,
        port,
        "POST",
        &format!("/peer/upload?path={}", enc(remote_path)),
        password,
        Some(&data),
    )?;
    if res.status >= 400 {
        return Err(res.text());
    }
    res.json()
}

/// Baixa um arquivo remoto para `dest`.
pub fn peer_download(
    host: &str,
    port: u16,
    password: Option<&str>,
    remote_path: &str,
    dest: &Path,
) -> Result<u64, String> {
    let res = http_request(
        host,
        port,
        "GET",
        &format!("/peer/download?path={}", enc(remote_path)),
        password,
        None,
    )?;
    if res.status >= 400 {
        return Err(res.text());
    }
    if let Some(parent) = dest.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(dest, &res.body).map_err(|e| e.to_string())?;
    Ok(res.body.len() as u64)
}

/// "Sincronizar" = espelhar uma pasta remota para `local_dir`, baixando apenas
/// arquivos novos ou com tamanho diferente. Retorna o resumo do que foi feito.
pub fn sync_pull(
    host: &str,
    port: u16,
    password: Option<&str>,
    remote_path: &str,
    local_dir: &Path,
    max_files: usize,
) -> Result<Value, String> {
    let mut downloaded = 0usize;
    let mut skipped = 0usize;
    let mut failed: Vec<String> = Vec::new();
    let mut stack: Vec<(String, std::path::PathBuf)> =
        vec![(remote_path.to_string(), local_dir.to_path_buf())];
    let mut visited = 0usize;
    while let Some((remote, local)) = stack.pop() {
        if visited > 5000 {
            break;
        }
        visited += 1;
        let listing = peer_list(host, port, password, &remote)?;
        let _ = std::fs::create_dir_all(&local);
        let entries = listing
            .get("entries")
            .and_then(|e| e.as_array())
            .cloned()
            .unwrap_or_default();
        for entry in entries {
            let name = entry.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let rpath = entry.get("path").and_then(|v| v.as_str()).unwrap_or("");
            let is_dir = entry.get("isDir").and_then(|v| v.as_bool()).unwrap_or(false);
            let size = entry.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
            if name.is_empty() || name.contains('/') || name == "." || name == ".." {
                continue;
            }
            let target = local.join(name);
            if is_dir {
                stack.push((rpath.to_string(), target));
                continue;
            }
            if downloaded >= max_files {
                continue;
            }
            let same = std::fs::metadata(&target)
                .map(|m| m.len() == size)
                .unwrap_or(false);
            if same {
                skipped += 1;
                continue;
            }
            match peer_download(host, port, password, rpath, &target) {
                Ok(_) => downloaded += 1,
                Err(e) => failed.push(format!("{name}: {e}")),
            }
        }
    }
    Ok(json!({
        "ok": failed.is_empty(),
        "downloaded": downloaded,
        "skipped": skipped,
        "failed": failed,
        "message": format!("Sincronização concluída: {downloaded} baixado(s), {skipped} já atualizado(s)"),
    }))
}
