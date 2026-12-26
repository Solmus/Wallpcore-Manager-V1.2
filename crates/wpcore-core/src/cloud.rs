//! Contas em nuvem reais: rclone (Google Drive, OneDrive, Dropbox,
//! Nextcloud/WebDAV) + contas Online Accounts do GNOME expostas pelo gvfs.
//!
//! O rclone é embutido no pacote ao lado do executável do app. Os remotes
//! ficam na configuração padrão do rclone (`~/.config/rclone/rclone.conf`);
//! metadados amigáveis (rótulo/e-mail) ficam em
//! `~/.config/wpcore-manager/cloud.json`. As contas rclone são montadas sob
//! demanda em um diretório FUSE gerenciado pelo app (ou no gvfs quando a
//! conta é do GNOME), e o restante do app navega esses caminhos como pastas
//! normais.

use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::util;

const GOA_BUS: &str = "org.gnome.OnlineAccounts";
const GOA_ROOT: &str = "/org/gnome/OnlineAccounts";
const GOA_ACCOUNTS_PREFIX: &str = "/org/gnome/OnlineAccounts/Accounts/";

static RUNTIME: OnceLock<Mutex<CloudRuntime>> = OnceLock::new();
static META_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static REMOTE_COUNTER: AtomicU64 = AtomicU64::new(1);

fn lock<T>(m: &'static Mutex<T>) -> MutexGuard<'static, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn runtime() -> &'static Mutex<CloudRuntime> {
    RUNTIME.get_or_init(|| {
        Mutex::new(CloudRuntime {
            oauth: None,
            controls: HashMap::new(),
            counter: 0,
        })
    })
}

// ---------------------------------------------------------------------------
// Tipos públicos (serializados para a interface)
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CloudAccount {
    pub id: String,
    pub name: String,
    pub label: String,
    pub provider: String,
    pub provider_label: String,
    pub email: String,
    /// rclone | goa | goa-unsupported
    pub backend: String,
    pub mount_path: String,
    pub mounted: bool,
    pub can_mount: bool,
    pub can_remove: bool,
    pub can_edit_label: bool,
    pub supported: bool,
    pub note: String,
    pub uri: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OAuthSession {
    pub id: String,
    pub provider: String,
    pub provider_label: String,
    pub remote: String,
    pub label: String,
    /// starting | waiting | success | error | cancelled
    pub status: String,
    pub auth_url: String,
    pub message: String,
    pub account_id: String,
    pub browser_opened: bool,
    pub started_at: u64,
    pub finished_at: u64,
}

struct CloudRuntime {
    oauth: Option<OAuthSession>,
    controls: HashMap<String, Arc<AtomicBool>>,
    counter: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct CloudMetaEntry {
    label: String,
    email: String,
    provider: String,
    provider_label: String,
    added_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
struct CloudMetaFile {
    accounts: HashMap<String, CloudMetaEntry>,
}

fn meta_path() -> PathBuf {
    util::config_dir().join("cloud.json")
}

fn load_meta() -> CloudMetaFile {
    fs::read_to_string(meta_path())
        .ok()
        .and_then(|text| serde_json::from_str::<CloudMetaFile>(&text).ok())
        .unwrap_or_default()
}

fn save_meta(meta: &CloudMetaFile) -> Result<(), String> {
    let path = meta_path();
    if let Some(parent) = path.parent() {
        util::ensure_dir(parent).map_err(|e| format!("configuração da nuvem: {e}"))?;
    }
    let text = serde_json::to_string_pretty(meta).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| format!("não foi possível salvar {}: {e}", path.display()))
}

fn set_meta_entry(remote: &str, entry: CloudMetaEntry) -> Result<(), String> {
    let _guard = lock(META_LOCK.get_or_init(|| Mutex::new(())));
    let mut meta = load_meta();
    meta.accounts.insert(remote.to_string(), entry);
    save_meta(&meta)
}

fn remove_meta_entry(remote: &str) {
    let _guard = lock(META_LOCK.get_or_init(|| Mutex::new(())));
    let mut meta = load_meta();
    if meta.accounts.remove(remote).is_some() {
        let _ = save_meta(&meta);
    }
}

// ---------------------------------------------------------------------------
// Utilidades gerais
// ---------------------------------------------------------------------------

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn clean_label(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let trimmed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        truncate_chars(&trimmed, 80)
    }
}

fn fnv1a(text: &str) -> u64 {
    let mut hash = 0xcbf29ce484222325u64;
    for byte in text.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn safe_slug(text: &str) -> String {
    let mut out = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' {
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push('_');
        }
        if out.len() >= 32 {
            break;
        }
    }
    if out.is_empty() {
        out.push_str("conta");
    }
    out
}

fn rclone_missing_message() -> String {
    "O componente de nuvem (rclone) não foi encontrado. Reinstale o Wallpcore Manager pelo pacote .deb oficial ou instale o pacote rclone.".to_string()
}

/// Localiza o rclone: override de ambiente/teste, embutido ao lado do binário
/// do app, e por fim no PATH do sistema.
pub fn rclone_bin() -> Option<PathBuf> {
    if let Some(value) = std::env::var_os("WPCORE_RCLONE") {
        if !value.is_empty() {
            let path = PathBuf::from(value);
            if path.is_file() {
                return Some(path);
            }
            return None;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join("rclone");
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    util::which("rclone")
}

fn rclone_cmd(bin: &Path) -> Command {
    let mut cmd = Command::new(bin);
    if let Ok(cfg) = std::env::var("WPCORE_RCLONE_CONFIG") {
        let cfg = cfg.trim();
        if !cfg.is_empty() {
            cmd.arg("--config").arg(cfg);
        }
    }
    cmd.stdin(Stdio::null());
    cmd
}

fn rclone_args_cmd(bin: &Path, args: &[String]) -> Command {
    let mut cmd = rclone_cmd(bin);
    cmd.args(args);
    cmd
}

/// Executa um comando com limite de tempo usando o `timeout` do coreutils
/// quando disponível (importante para não travar o bridge com rede lenta).
fn output_timed(cmd: &mut Command, timeout_secs: u64) -> Result<Output, String> {
    if let Some(timeout_bin) = util::which("timeout") {
        let program = cmd.get_program().to_os_string();
        let args: Vec<std::ffi::OsString> = cmd.get_args().map(|a| a.to_os_string()).collect();
        let mut wrapped = Command::new(timeout_bin);
        wrapped
            .arg("--kill-after=2s")
            .arg(format!("{timeout_secs}s"))
            .arg(program)
            .args(args)
            .stdin(Stdio::null());
        return wrapped
            .output()
            .map_err(|e| format!("falha ao executar comando: {e}"));
    }
    cmd.stdin(Stdio::null())
        .output()
        .map_err(|e| format!("falha ao executar comando: {e}"))
}

fn timed_out(out: &Output) -> bool {
    matches!(out.status.code(), Some(124) | Some(137))
}

/// Executa um comando desacoplado de stdout/stderr (necessário para o
/// `rclone mount --daemon`: o daemon não pode herdar os pipes do bridge).
fn status_timed(cmd: &mut Command, timeout_secs: u64) -> Result<std::process::ExitStatus, String> {
    let Some(timeout_bin) = util::which("timeout") else {
        return cmd
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("falha ao executar rclone: {e}"));
    };
    let program = cmd.get_program().to_os_string();
    let args: Vec<std::ffi::OsString> = cmd.get_args().map(|a| a.to_os_string()).collect();
    let mut wrapped = Command::new(timeout_bin);
    wrapped
        .arg("--kill-after=2s")
        .arg(format!("{timeout_secs}s"))
        .arg(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    wrapped
        .status()
        .map_err(|e| format!("falha ao executar rclone: {e}"))
}

fn summarize_output(out: &Output) -> String {
    if timed_out(out) {
        return "tempo limite excedido (verifique a conexão com a internet)".into();
    }
    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&out.stderr),
        String::from_utf8_lossy(&out.stdout)
    );
    let lines: Vec<String> = combined
        .lines()
        .map(|l| l.trim())
        .filter(|l| {
            !l.is_empty()
                && !l.contains("NOTICE:")
                && !l.contains("Unsolicited response received on idle HTTP channel")
        })
        .map(|l| l.to_string())
        .collect();
    if lines.is_empty() {
        "sem detalhes do comando".into()
    } else {
        truncate_chars(&lines.join(" "), 420)
    }
}

fn run_rclone_out(bin: &Path, args: &[String], timeout_secs: u64) -> Result<Output, String> {
    let mut cmd = rclone_args_cmd(bin, args);
    output_timed(&mut cmd, timeout_secs)
}

// ---------------------------------------------------------------------------
// Configuração do rclone
// ---------------------------------------------------------------------------

fn config_dump_with(bin: &Path) -> Result<HashMap<String, Value>, String> {
    let args = vec!["config".to_string(), "dump".to_string()];
    let out = run_rclone_out(bin, &args, 15)?;
    if !out.status.success() {
        return Err(format!(
            "não foi possível ler a configuração do rclone ({})",
            summarize_output(&out)
        ));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(HashMap::new());
    }
    let value: Value = serde_json::from_str(trimmed)
        .map_err(|e| format!("resposta inválida do rclone (config dump): {e}"))?;
    let mut map = HashMap::new();
    if let Some(obj) = value.as_object() {
        for (name, cfg) in obj {
            map.insert(name.clone(), cfg.clone());
        }
    }
    Ok(map)
}

fn unique_remote_name(prefix: &str, dump: &HashMap<String, Value>) -> String {
    let mut attempt = 0u64;
    loop {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        let seq = REMOTE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id() as u64;
        let mut x = nanos
            ^ (pid << 32)
            ^ seq.wrapping_mul(0x9e37_79b9_7f4a_7c15)
            ^ attempt.wrapping_mul(0xbf58_476d_1ce4_e5b9);
        x ^= x >> 33;
        x = x.wrapping_mul(0xff51_afd7_ed55_8ccd);
        x ^= x >> 33;
        let candidate = format!("{prefix}{:08x}", (x & 0xffff_ffff) as u32);
        if !dump.contains_key(&candidate) {
            return candidate;
        }
        attempt += 1;
    }
}

fn validate_remote_name(name: &str) -> Result<(), String> {
    if name.is_empty()
        || name.len() > 128
        || name.starts_with('-')
        || name.chars().any(|c| c.is_control() || c == '/' || c == '\\')
    {
        return Err("identificador de conta rclone inválido".into());
    }
    Ok(())
}

fn provider_from_rclone(rtype: &str, vendor: &str) -> (String, String) {
    let (id, label) = match rtype {
        "drive" => ("gdrive", "Google Drive"),
        "onedrive" => ("onedrive", "OneDrive"),
        "dropbox" => ("dropbox", "Dropbox"),
        "webdav" => match vendor {
            "nextcloud" => ("nextcloud", "Nextcloud"),
            "owncloud" => ("nextcloud", "ownCloud"),
            _ => ("webdav", "WebDAV"),
        },
        "box" => ("box", "Box"),
        "pcloud" => ("pcloud", "pCloud"),
        "mega" => ("mega", "MEGA"),
        "google photos" | "googlephotos" => ("gphotos", "Google Fotos"),
        "s3" => ("s3", "Amazon S3"),
        "b2" => ("b2", "Backblaze B2"),
        "sftp" => ("sftp", "SFTP"),
        "ftp" => ("ftp", "FTP"),
        "" => ("cloud", "Nuvem"),
        other => {
            let label = format!("Nuvem ({other})");
            return ("cloud".to_string(), label);
        }
    };
    (id.to_string(), label.to_string())
}

fn config_value<'a>(opts: &'a Value, key: &str) -> &'a str {
    opts.get(key).and_then(Value::as_str).unwrap_or("")
}

fn build_rclone_account(name: &str, opts: &Value, meta: &CloudMetaFile) -> CloudAccount {
    let rtype = config_value(opts, "type");
    let vendor = config_value(opts, "vendor");
    let (provider, provider_label) = provider_from_rclone(rtype, vendor);
    let entry = meta.accounts.get(name);
    let label = entry
        .map(|e| e.label.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| provider_label.clone());
    let mut email = entry.map(|e| e.email.clone()).unwrap_or_default();
    if email.is_empty() && rtype == "webdav" {
        email = config_value(opts, "user").to_string();
    }
    let mount_path = mount_point_for(name).to_string_lossy().to_string();
    let mounted = is_mounted(Path::new(&mount_path));
    CloudAccount {
        id: format!("rclone:{name}"),
        name: name.to_string(),
        label,
        provider,
        provider_label,
        email,
        backend: "rclone".to_string(),
        mount_path,
        mounted,
        can_mount: true,
        can_remove: true,
        can_edit_label: true,
        supported: true,
        note: String::new(),
        uri: format!("{name}:"),
    }
}

// ---------------------------------------------------------------------------
// Pontos de montagem FUSE e estado
// ---------------------------------------------------------------------------

fn mount_root() -> PathBuf {
    if let Ok(value) = std::env::var("WPCORE_CLOUD_MOUNT_ROOT") {
        let value = value.trim();
        if !value.is_empty() {
            return PathBuf::from(value);
        }
    }
    let runtime_root = util::runtime_dir().join("wpcore-manager").join("cloud");
    if fs::create_dir_all(&runtime_root).is_ok() {
        runtime_root
    } else {
        util::data_dir().join("cloud-mounts")
    }
}

pub fn mount_point_for(remote: &str) -> PathBuf {
    mount_root().join(format!("{}-{:08x}", safe_slug(remote), fnv1a(remote) as u32))
}

fn unescape_mountinfo(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 3 < bytes.len() {
            if let Ok(value) = u8::from_str_radix(&text[i + 1..i + 4], 8) {
                out.push(value as char);
                i += 4;
                continue;
            }
        }
        out.push(bytes[i] as char);
        i += 1;
    }
    out
}

fn is_mounted(path: &Path) -> bool {
    let target = path.to_string_lossy();
    let Ok(info) = fs::read_to_string("/proc/self/mountinfo") else {
        return false;
    };
    for line in info.lines() {
        let mut fields = line.split_whitespace();
        let _id = fields.next();
        let _parent = fields.next();
        let _majmin = fields.next();
        let _root = fields.next();
        if let Some(point) = fields.next() {
            if unescape_mountinfo(point) == target {
                return true;
            }
        }
    }
    false
}

// ---------------------------------------------------------------------------
// Montagem/desmontagem rclone
// ---------------------------------------------------------------------------

fn log_tail(path: &Path, max_chars: usize) -> String {
    let Ok(text) = fs::read_to_string(path) else {
        return String::new();
    };
    let lines: Vec<&str> = text
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect();
    if lines.is_empty() {
        return String::new();
    }
    let tail = lines[lines.len().saturating_sub(4)..].join(" · ");
    truncate_chars(&tail, max_chars)
}

fn mount_rclone(bin: &Path, name: &str) -> Result<String, String> {
    let mount_point = mount_point_for(name);
    if is_mounted(&mount_point) {
        return Ok(mount_point.to_string_lossy().to_string());
    }
    fs::create_dir_all(&mount_point).map_err(|e| {
        format!(
            "não foi possível criar o ponto de montagem {}: {e}",
            mount_point.display()
        )
    })?;
    let cache_dir = util::cache_dir().join("rclone");
    let _ = fs::create_dir_all(&cache_dir);
    let log_file = cache_dir.join(format!("mount-{}.log", safe_slug(name)));
    let _ = fs::write(&log_file, "");

    let args: Vec<String> = vec![
        "mount".into(),
        format!("{name}:"),
        mount_point.to_string_lossy().to_string(),
        "--daemon".into(),
        "--daemon-wait".into(),
        "20s".into(),
        "--vfs-cache-mode".into(),
        "writes".into(),
        "--dir-cache-time".into(),
        "15s".into(),
        "--poll-interval".into(),
        "15s".into(),
        "--cache-dir".into(),
        cache_dir.to_string_lossy().to_string(),
        "--log-file".into(),
        log_file.to_string_lossy().to_string(),
        "--log-level".into(),
        "ERROR".into(),
    ];
    let mut cmd = rclone_args_cmd(bin, &args);
    let status = status_timed(&mut cmd, 35)?;
    for _ in 0..20 {
        if is_mounted(&mount_point) {
            return Ok(mount_point.to_string_lossy().to_string());
        }
        std::thread::sleep(Duration::from_millis(150));
    }
    let log_detail = log_tail(&log_file, 480);
    let detail = if !log_detail.is_empty() {
        log_detail
    } else if status.success() || is_mounted(&mount_point) {
        "o rclone iniciou, mas a pasta não apareceu montada (verifique o fusermount3/FUSE)".to_string()
    } else {
        format!(
            "o rclone mount terminou com {}{}",
            status
                .code()
                .map(|c| format!("código {c}"))
                .unwrap_or_else(|| "sinal".to_string()),
            if matches!(status.code(), Some(124) | Some(137)) {
                " (tempo limite excedido; verifique a conexão)"
            } else {
                ""
            }
        )
    };
    Err(truncate_chars(&detail, 480))
}

fn unmount_rclone(name: &str) -> Result<String, String> {
    unmount_mount_point(&mount_point_for(name))
}

fn unmount_mount_point(mount_point: &Path) -> Result<String, String> {
    if !is_mounted(mount_point) {
        let _ = fs::remove_dir(mount_point);
        return Ok("A conta já estava desmontada".into());
    }
    let mp = mount_point.to_string_lossy().to_string();
    let (helper, args): (PathBuf, Vec<String>) = if let Some(bin) = util::which("fusermount3") {
        (bin, vec!["-u".into(), mp])
    } else if let Some(bin) = util::which("fusermount") {
        (bin, vec!["-u".into(), mp])
    } else if let Some(bin) = util::which("umount") {
        (bin, vec![mp])
    } else {
        return Err(
            "fusermount3/fusermount não encontrado; não é possível desmontar a conta com segurança."
                .into(),
        );
    };
    let mut last_detail = String::new();
    let mut unmounted = false;
    // Alguns processos (pré-visualização, listagem em andamento) podem manter
    // a pasta ocupada por alguns instantes; tenta novamente antes de desistir.
    for attempt in 0..6 {
        let mut cmd = Command::new(&helper);
        cmd.args(&args);
        let out = output_timed(&mut cmd, 15)?;
        if out.status.success() || !is_mounted(mount_point) {
            unmounted = true;
            break;
        }
        last_detail = summarize_output(&out);
        if attempt < 5 {
            std::thread::sleep(Duration::from_millis(250));
        }
    }
    if !unmounted {
        return Err(format!(
            "não foi possível desmontar {}: {last_detail}. Feche arquivos abertos na pasta e tente novamente.",
            mount_point.display()
        ));
    }
    for _ in 0..30 {
        if !is_mounted(mount_point) {
            let _ = fs::remove_dir(mount_point);
            return Ok("Conta desmontada".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err(format!(
        "a pasta {} ainda está em uso após desmontar. Feche arquivos abertos e tente novamente.",
        mount_point.display()
    ))
}

/// Desmonta as montagens rclone gerenciadas pelo app ao encerrar, para não
/// deixar pastas FUSE penduradas no diretório de runtime do usuário.
pub fn shutdown_mounts() {
    let root = mount_root();
    let root_text = root.to_string_lossy().to_string();
    let Ok(info) = fs::read_to_string("/proc/self/mountinfo") else {
        return;
    };
    let mut points: Vec<String> = Vec::new();
    for line in info.lines() {
        let Some((left, right)) = line.split_once(" - ") else {
            continue;
        };
        let Some(fstype) = right.split_whitespace().next() else {
            continue;
        };
        if fstype != "fuse.rclone" {
            continue;
        }
        let Some(point) = left.split_whitespace().nth(4) else {
            continue;
        };
        let point = unescape_mountinfo(point);
        if point.starts_with(&(root_text.clone() + "/")) {
            points.push(point);
        }
    }
    for point in points {
        let _ = unmount_mount_point(Path::new(&point));
    }
}

fn delete_rclone_remote(bin: &Path, name: &str) {
    validate_remote_name(name).ok();
    let args = vec![
        "config".to_string(),
        "delete".to_string(),
        "--".to_string(),
        name.to_string(),
    ];
    let _ = run_rclone_out(bin, &args, 15);
}

fn test_rclone_remote(bin: &Path, name: &str) -> Result<(), String> {
    let args: Vec<String> = vec![
        "lsd".into(),
        "--max-depth".into(),
        "1".into(),
        "--timeout".into(),
        "15s".into(),
        "--contimeout".into(),
        "10s".into(),
        "--retries".into(),
        "1".into(),
        "--low-level-retries".into(),
        "1".into(),
        format!("{name}:"),
    ];
    let out = run_rclone_out(bin, &args, 25)?;
    if out.status.success() {
        Ok(())
    } else {
        Err(summarize_output(&out))
    }
}

// ---------------------------------------------------------------------------
// Contas Online Accounts do GNOME (GOA / gvfs)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
struct GoaAccount {
    id: String,
    provider_type: String,
    provider_name: String,
    identity: String,
    files_uri: String,
    files_disabled: bool,
}

fn gdbus_introspect(path: &str) -> Option<String> {
    let gdbus = util::which("gdbus")?;
    let args: Vec<String> = vec![
        "introspect".into(),
        "--session".into(),
        "--dest".into(),
        GOA_BUS.into(),
        "--object-path".into(),
        path.into(),
        "--recurse".into(),
    ];
    let mut cmd = Command::new(gdbus);
    cmd.args(&args);
    let out = output_timed(&mut cmd, 6).ok()?;
    if !out.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Extrai uma propriedade `readonly <tipo> Nome = <valor>;` de uma interface
/// específica na saída de `gdbus introspect`.
fn gdbus_prop(xml: &str, interface: &str, prop: &str) -> Option<String> {
    let mut current_iface = String::new();
    for line in xml.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("interface ") && trimmed.ends_with('{') {
            current_iface = trimmed
                .trim_start_matches("interface ")
                .trim_end_matches('{')
                .trim()
                .to_string();
            continue;
        }
        if trimmed == "};" {
            current_iface.clear();
            continue;
        }
        if current_iface != interface || !trimmed.ends_with(';') {
            continue;
        }
        let Some(eq) = trimmed.find(" = ") else {
            continue;
        };
        let lhs = &trimmed[..eq];
        let rhs = &trimmed[eq + 3..trimmed.len() - 1].trim();
        let name = lhs.split_whitespace().last().unwrap_or("");
        if name != prop {
            continue;
        }
        if let Some(rest) = rhs.strip_prefix('\'') {
            let inner = rest.strip_suffix('\'').unwrap_or(rest);
            return Some(gvariant_unescape(inner));
        }
        return Some(rhs.to_string());
    }
    None
}

fn gvariant_unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(next) = chars.next() {
                out.push(next);
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn gdbus_bool(xml: &str, iface: &str, prop: &str) -> bool {
    gdbus_prop(xml, iface, prop)
        .map(|v| v == "true")
        .unwrap_or(false)
}

fn parse_goa_accounts() -> Vec<GoaAccount> {
    let full = match gdbus_introspect(GOA_ROOT) {
        Some(text) => text,
        None => return Vec::new(),
    };
    let mut account_nodes: Vec<String> = Vec::new();
    let mut files_nodes: Vec<(String, String)> = Vec::new(); // (account node, files node)
    for line in full.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed.strip_prefix("node ") else {
            continue;
        };
        let Some(path) = rest.strip_suffix(" {") else {
            continue;
        };
        if !path.starts_with(GOA_ACCOUNTS_PREFIX) {
            continue;
        }
        if let Some((parent, leaf)) = path.rsplit_once('/') {
            if leaf == "Files" && parent.starts_with(GOA_ACCOUNTS_PREFIX) {
                files_nodes.push((parent.to_string(), path.to_string()));
            } else {
                account_nodes.push(path.to_string());
            }
        }
    }
    account_nodes.sort();
    account_nodes.dedup();

    let mut out = Vec::new();
    for node in account_nodes {
        let Some(xml) = gdbus_introspect(&node) else {
            continue;
        };
        let account_iface = "org.gnome.OnlineAccounts.Account";
        let id = gdbus_prop(&xml, account_iface, "Id").unwrap_or_else(|| {
            node.rsplit('/').next().unwrap_or("").to_string()
        });
        if id.is_empty() {
            continue;
        }
        let provider_type = gdbus_prop(&xml, account_iface, "ProviderType").unwrap_or_default();
        let provider_name = gdbus_prop(&xml, account_iface, "ProviderName").unwrap_or_default();
        let identity = gdbus_prop(&xml, account_iface, "PresentationIdentity")
            .filter(|v| !v.trim().is_empty())
            .or_else(|| gdbus_prop(&xml, account_iface, "Identity"))
            .unwrap_or_default();
        let files_disabled = gdbus_bool(&xml, account_iface, "FilesDisabled");
        let mut files_uri = gdbus_prop(&xml, "org.gnome.OnlineAccounts.Files", "Uri")
            .unwrap_or_default();
        if files_uri.is_empty() {
            if let Some((_, files_node)) = files_nodes.iter().find(|(parent, _)| parent == &node) {
                if let Some(files_xml) = gdbus_introspect(files_node) {
                    files_uri = gdbus_prop(&files_xml, "org.gnome.OnlineAccounts.Files", "Uri")
                        .unwrap_or_default();
                }
            }
        }
        out.push(GoaAccount {
            id,
            provider_type,
            provider_name,
            identity,
            files_uri,
            files_disabled,
        });
    }
    out
}

fn gvfs_backend_available(scheme: &str) -> bool {
    // gvfsd-<backend> costuma ficar em /usr/libexec ou /usr/lib/gvfs (e pode
    // aparecer no PATH em instalações antigas).
    let backend = format!("gvfsd-{scheme}");
    if util::which(&backend).is_some() {
        return true;
    }
    for dir in ["/usr/libexec", "/usr/lib/gvfs", "/usr/lib64/gvfs"] {
        if Path::new(dir).join(&backend).is_file() {
            return true;
        }
    }
    false
}

fn gvfs_scheme_for_uri(uri: &str) -> String {
    uri.split_once("://")
        .map(|(scheme, _)| scheme.to_string())
        .unwrap_or_default()
    .to_lowercase()
}

fn gvfs_backend_name_for_scheme(scheme: &str) -> String {
    match scheme {
        "google-drive" => "google".into(),
        "dav" | "dav+sd" => "dav".into(),
        other => other
            .split('+')
            .next()
            .unwrap_or(other)
            .to_string(),
    }
}

fn gvfs_candidates_for_uri(uri: &str) -> Vec<PathBuf> {
    let gvfs = util::runtime_dir().join("gvfs");
    let scheme = uri
        .split_once("://")
        .map(|(scheme, _)| scheme.to_string())
        .unwrap_or_default();
    if scheme.is_empty() {
        return Vec::new();
    }
    let rest = uri.split_once("://").map(|(_, r)| r).unwrap_or("");
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = authority.rsplit('@').next().unwrap_or(authority);
    let host_decoded = util::percent_decode(host).to_lowercase();
    let host_encoded = host.to_lowercase();
    let mut all = Vec::new();
    let mut exact = Vec::new();
    if let Ok(read) = fs::read_dir(&gvfs) {
        for entry in read.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let prefix = format!("{scheme}:");
            if !name.starts_with(&prefix) {
                continue;
            }
            all.push(path.clone());
            let decoded_name = util::percent_decode(&name).to_lowercase();
            if !host_decoded.is_empty()
                && (decoded_name.contains(&host_decoded) || decoded_name.contains(&host_encoded))
            {
                exact.push(path);
            }
        }
    }
    if !exact.is_empty() {
        return exact;
    }
    if all.len() == 1 {
        return all;
    }
    Vec::new()
}

fn find_gvfs_path(uri: &str) -> String {
    gvfs_candidates_for_uri(uri)
        .into_iter()
        .find(|p| p.is_dir())
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

fn mount_goa(uri: &str) -> Result<String, String> {
    let existing = find_gvfs_path(uri);
    if !existing.is_empty() {
        return Ok(existing);
    }
    let Some(gio) = util::which("gio") else {
        return Err("O comando 'gio' (gvfs) não foi encontrado no sistema.".into());
    };
    let mut cmd = Command::new(gio);
    cmd.arg("mount").arg(uri);
    let out = output_timed(&mut cmd, 25)?;
    for _ in 0..30 {
        let found = find_gvfs_path(uri);
        if !found.is_empty() {
            return Ok(found);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if out.status.success() {
        Err("A conta foi montada, mas a pasta não apareceu em gvfs. Verifique se o gvfs-fuse está ativo.".into())
    } else {
        let detail = summarize_output(&out);
        Err(format!(
            "não foi possível montar a conta do GNOME: {detail}. Abra Contas online e verifique a conexão."
        ))
    }
}

fn unmount_goa(uri: &str) -> Result<String, String> {
    let Some(gio) = util::which("gio") else {
        return Err("O comando 'gio' (gvfs) não foi encontrado no sistema.".into());
    };
    let mut cmd = Command::new(gio);
    cmd.arg("mount").arg("-u").arg(uri);
    let out = output_timed(&mut cmd, 15)?;
    if !out.status.success() {
        let detail = summarize_output(&out);
        return Err(format!("não foi possível desmontar a conta do GNOME: {detail}"));
    }
    Ok("Conta desmontada".into())
}

fn build_goa_account(acc: &GoaAccount) -> CloudAccount {
    let ptype = acc.provider_type.to_lowercase();
    let (provider, provider_label) = match ptype.as_str() {
        "google" => ("gdrive".to_string(), "Google Drive".to_string()),
        "ms_graph" | "windows_live" | "onedrive" | "microsoft" => {
            ("onedrive".to_string(), "OneDrive".to_string())
        }
        "owncloud" | "nextcloud" => ("nextcloud".to_string(), "Nextcloud / ownCloud".to_string()),
        "webdav" => ("webdav".to_string(), "WebDAV".to_string()),
        "dropbox" => ("dropbox".to_string(), "Dropbox".to_string()),
        _ => {
            let label = if acc.provider_name.trim().is_empty() {
                "Conta online".to_string()
            } else {
                acc.provider_name.trim().to_string()
            };
            ("cloud".to_string(), label)
        }
    };
    let scheme = gvfs_scheme_for_uri(&acc.files_uri);
    let has_uri = !acc.files_uri.is_empty() && !acc.files_disabled;
    let backend_name = gvfs_backend_name_for_scheme(&scheme);
    let backend_ok = has_uri && gvfs_backend_available(&backend_name);
    if !backend_ok {
        let note = if ptype == "google" {
            "O GNOME 50 (gvfs/Contas online) não oferece mais acesso aos arquivos do Google Drive. Conecte a conta pelo rclone para ver e abrir os arquivos aqui.".to_string()
        } else if acc.files_disabled {
            "Os arquivos desta conta estão desativados nas Contas online do GNOME.".to_string()
        } else if acc.files_uri.is_empty() {
            "Esta conta do GNOME não oferece acesso a arquivos (Files indisponível).".to_string()
        } else {
            format!(
                "O backend gvfs necessário ({backend_name}) não está instalado neste sistema."
            )
        };
        return CloudAccount {
            id: format!("goa:{}", acc.id),
            name: acc.id.clone(),
            label: provider_label.clone(),
            provider,
            provider_label,
            email: acc.identity.clone(),
            backend: "goa-unsupported".to_string(),
            mount_path: String::new(),
            mounted: false,
            can_mount: false,
            can_remove: false,
            can_edit_label: false,
            supported: false,
            note,
            uri: acc.files_uri.clone(),
        };
    }
    let mount_path = find_gvfs_path(&acc.files_uri);
    let mounted = !mount_path.is_empty();
    CloudAccount {
        id: format!("goa:{}", acc.id),
        name: acc.id.clone(),
        label: provider_label.clone(),
        provider,
        provider_label,
        email: acc.identity.clone(),
        backend: "goa".to_string(),
        mount_path,
        mounted,
        can_mount: true,
        can_remove: false,
        can_edit_label: false,
        supported: true,
        note: String::new(),
        uri: acc.files_uri.clone(),
    }
}

fn list_goa_accounts() -> Vec<CloudAccount> {
    parse_goa_accounts()
        .iter()
        .map(build_goa_account)
        .collect()
}

// ---------------------------------------------------------------------------
// Listagem de contas
// ---------------------------------------------------------------------------

pub fn accounts_response() -> Value {
    let mut accounts: Vec<CloudAccount> = Vec::new();
    let mut rclone_available = false;
    let mut rclone_message = String::new();

    match rclone_bin() {
        Some(bin) => match config_dump_with(&bin) {
            Ok(dump) => {
                rclone_available = true;
                let meta = load_meta();
                for (name, opts) in &dump {
                    accounts.push(build_rclone_account(name, opts, &meta));
                }
            }
            Err(err) => {
                rclone_message = err;
            }
        },
        None => {
            rclone_message = rclone_missing_message();
        }
    }

    accounts.extend(list_goa_accounts());

    accounts.sort_by(|a, b| {
        let key = |c: &CloudAccount| {
            (
                if c.supported { 0u8 } else { 1u8 },
                c.provider_label.to_lowercase(),
                c.email.to_lowercase(),
                c.label.to_lowercase(),
                c.name.clone(),
            )
        };
        key(a).cmp(&key(b))
    });

    json!({
        "accounts": accounts,
        "rcloneAvailable": rclone_available,
        "rcloneMessage": rclone_message,
        "mountRoot": mount_root().to_string_lossy().to_string(),
    })
}

// ---------------------------------------------------------------------------
// Montar / desmontar / remover contas
// ---------------------------------------------------------------------------

pub fn mount_account(id: &str) -> Result<String, String> {
    if let Some(name) = id.strip_prefix("rclone:") {
        validate_remote_name(name)?;
        let bin = rclone_bin().ok_or_else(rclone_missing_message)?;
        let dump = config_dump_with(&bin)?;
        if !dump.contains_key(name) {
            return Err(format!("Conta rclone não encontrada na configuração: {name}"));
        }
        return mount_rclone(&bin, name);
    }
    if let Some(goa_id) = id.strip_prefix("goa:") {
        let accounts = list_goa_accounts();
        let acc = accounts
            .iter()
            .find(|a| a.id == id)
            .ok_or_else(|| {
                format!(
                    "Conta do GNOME ({goa_id}) não encontrada. Ela pode ter sido removida em Contas online."
                )
            })?;
        if !acc.can_mount {
            return Err(if acc.note.is_empty() {
                "Esta conta não pode ser montada pelo gvfs.".into()
            } else {
                acc.note.clone()
            });
        }
        if acc.uri.trim().is_empty() {
            return Err("Conta sem endereço de arquivos (Files).".into());
        }
        return mount_goa(&acc.uri);
    }
    Err("Conta de nuvem inválida".into())
}

pub fn unmount_account(id: &str) -> Result<String, String> {
    if let Some(name) = id.strip_prefix("rclone:") {
        validate_remote_name(name)?;
        return unmount_rclone(name);
    }
    if let Some(_goa_id) = id.strip_prefix("goa:") {
        let accounts = list_goa_accounts();
        let acc = accounts
            .iter()
            .find(|a| a.id == id)
            .ok_or_else(|| "Conta do GNOME não encontrada. Ela pode ter sido removida em Contas online.".to_string())?;
        if acc.uri.trim().is_empty() {
            return Err("Conta sem endereço de arquivos para desmontar.".into());
        }
        return unmount_goa(&acc.uri);
    }
    Err("Conta de nuvem inválida".into())
}

pub fn remove_account(id: &str) -> Result<String, String> {
    if id.starts_with("goa:") {
        return Err(
            "Contas do GNOME devem ser removidas em Configurações → Contas online.".into(),
        );
    }
    let Some(name) = id.strip_prefix("rclone:") else {
        return Err("Conta de nuvem inválida".into());
    };
    validate_remote_name(name)?;
    let bin = rclone_bin().ok_or_else(rclone_missing_message)?;
    let dump = config_dump_with(&bin)?;
    if !dump.contains_key(name) {
        return Err("Conta rclone não encontrada na configuração.".into());
    }
    let mount_point = mount_point_for(name);
    if is_mounted(&mount_point) {
        unmount_rclone(name)?;
    }
    let args = vec![
        "config".to_string(),
        "delete".to_string(),
        "--".to_string(),
        name.to_string(),
    ];
    let out = run_rclone_out(&bin, &args, 15)?;
    if !out.status.success() {
        return Err(format!(
            "não foi possível remover a conta do rclone: {}",
            summarize_output(&out)
        ));
    }
    let after = config_dump_with(&bin)?;
    if after.contains_key(name) {
        return Err("o rclone não removeu a conta da configuração".into());
    }
    let _ = fs::remove_dir(&mount_point);
    remove_meta_entry(name);
    Ok("Conta removida".into())
}

// ---------------------------------------------------------------------------
// Contas OAuth via rclone authorize (Google Drive, OneDrive, Dropbox)
// ---------------------------------------------------------------------------

fn is_local_auth_url(url: &str) -> bool {
    url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:")
}

fn open_browser(url: &str) -> Result<(), String> {
    if !is_local_auth_url(url) {
        return Err("link de autorização inválido".into());
    }
    let (program, args): (PathBuf, Vec<String>) = if let Some(bin) = util::which("xdg-open") {
        (bin, vec![url.to_string()])
    } else if let Some(bin) = util::which("gio") {
        (bin, vec!["open".to_string(), url.to_string()])
    } else {
        return Err("xdg-open não encontrado; copie o link e abra manualmente no navegador.".into());
    };
    Command::new(program)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("não foi possível abrir o navegador: {e}"))?;
    Ok(())
}

fn extract_auth_url(text: &str) -> Option<String> {
    for prefix in ["http://127.0.0.1:", "http://localhost:"] {
        let mut search = text;
        while let Some(pos) = search.find(prefix) {
            let rest = &search[pos..];
            let end = rest
                .find(|c: char| c.is_whitespace() || c == '"' || c == '\'' || c == '<' || c == '>')
                .unwrap_or(rest.len());
            let url = rest[..end].trim_end_matches(['.', ',', ';']).to_string();
            if url.contains("/auth") && url.len() <= 2048 {
                return Some(url);
            }
            let next = pos + prefix.len();
            if next >= search.len() {
                break;
            }
            search = &search[next..];
        }
    }
    None
}

fn parse_auth_token(text: &str) -> Option<String> {
    let start = text.find("Paste the following into your remote machine")?;
    let after = &text[start..];
    let line_end = after.find('\n')?;
    let region = &after[line_end + 1..];
    let end = region.find("End paste")?;
    let token = region[..end].trim();
    if token.is_empty() {
        return None;
    }
    let first = token.find('{')?;
    let last = token.rfind('}')?;
    if last <= first {
        return None;
    }
    Some(token[first..=last].to_string())
}

fn update_session<F: FnOnce(&mut OAuthSession)>(id: &str, f: F) {
    let mut rt = lock(runtime());
    if let Some(session) = rt.oauth.as_mut() {
        if session.id == id {
            f(session);
        }
    }
}

fn configure_oauth_remote(bin: &Path, remote: &str, rtype: &str, token: &str) -> Result<(), String> {
    let args: Vec<String> = vec![
        "config".into(),
        "create".into(),
        "--non-interactive".into(),
        "--".into(),
        remote.into(),
        rtype.into(),
        "token".into(),
        token.into(),
    ];
    let out = run_rclone_out(bin, &args, 25)?;
    let dump = config_dump_with(bin)?;
    if dump.contains_key(remote) {
        return Ok(());
    }
    delete_rclone_remote(bin, remote);
    let detail = summarize_output(&out);
    Err(format!(
        "não foi possível salvar a conta autorizada no rclone: {detail}"
    ))
}

fn oauth_worker(
    session_id: String,
    bin: PathBuf,
    remote: String,
    rtype: String,
    provider_label: String,
    label: String,
    provider: String,
    cancel: Arc<AtomicBool>,
) {
    let mut child = match rclone_cmd(&bin)
        .arg("authorize")
        .arg(&rtype)
        .arg("--auth-no-open-browser")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(err) => {
            update_session(&session_id, |s| {
                s.status = "error".into();
                s.message = format!("não foi possível iniciar a autorização do rclone: {err}");
                s.finished_at = util::now_secs();
            });
            lock(runtime()).controls.remove(&session_id);
            return;
        }
    };

    let out_buf = Arc::new(Mutex::new(String::new()));
    let err_buf = Arc::new(Mutex::new(String::new()));
    let out_reader = child.stdout.take().map(|pipe| {
        let buf = out_buf.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(pipe);
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                if let Ok(mut guard) = buf.lock() {
                    guard.push_str(&line);
                }
                line.clear();
            }
        })
    });
    let err_reader = child.stderr.take().map(|pipe| {
        let buf = err_buf.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(pipe);
            let mut line = String::new();
            while reader.read_line(&mut line).unwrap_or(0) > 0 {
                if let Ok(mut guard) = buf.lock() {
                    guard.push_str(&line);
                }
                line.clear();
            }
        })
    });

    let mut browser_attempted = false;
    let mut url_announced = false;
    let status = loop {
        if cancel.load(Ordering::Relaxed) {
            let _ = child.kill();
            let _ = child.wait();
            // Leitores são desacoplados: se algum subprocesso herdou os pipes,
            // não podemos bloquear o cancelamento esperando o EOF.
            drop(out_reader);
            drop(err_reader);
            update_session(&session_id, |s| {
                s.status = "cancelled".into();
                s.message = "Conexão cancelada".into();
                s.finished_at = util::now_secs();
            });
            lock(runtime()).controls.remove(&session_id);
            return;
        }
        if !url_announced {
            let combined = {
                let err_text = err_buf
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                let out_text = out_buf
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                format!("{err_text}\n{out_text}")
            };
            if let Some(url) = extract_auth_url(&combined) {
                url_announced = true;
                let mut opened = false;
                if !browser_attempted && std::env::var_os("WPCORE_CLOUD_NO_BROWSER").is_none() {
                    browser_attempted = true;
                    opened = open_browser(&url).is_ok();
                }
                update_session(&session_id, |s| {
                    s.status = "waiting".into();
                    s.auth_url = url.clone();
                    s.browser_opened = opened;
                    s.message = "Aguardando autorização no navegador…".into();
                });
            }
        }
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {}
            Err(err) => {
                update_session(&session_id, |s| {
                    s.status = "error".into();
                    s.message = format!("falha ao aguardar o rclone: {err}");
                    s.finished_at = util::now_secs();
                });
                lock(runtime()).controls.remove(&session_id);
                return;
            }
        }
        std::thread::sleep(Duration::from_millis(100));
    };

    if let Some(handle) = out_reader {
        let _ = handle.join();
    }
    if let Some(handle) = err_reader {
        let _ = handle.join();
    }

    if cancel.load(Ordering::Relaxed) {
        update_session(&session_id, |s| {
            s.status = "cancelled".into();
            s.message = "Conexão cancelada".into();
            s.finished_at = util::now_secs();
        });
        lock(runtime()).controls.remove(&session_id);
        return;
    }

    let stdout = out_buf.lock().map(|g| g.clone()).unwrap_or_default();
    let stderr = err_buf.lock().map(|g| g.clone()).unwrap_or_default();
    let combined = format!("{stdout}\n{stderr}");
    let token = parse_auth_token(&combined);
    let Some(token) = token else {
        let raw = truncate_chars(combined.trim(), 420);
        let exit_note = status
            .code()
            .map(|c| format!(" (código {c})"))
            .unwrap_or_default();
        update_session(&session_id, |s| {
            s.status = "error".into();
            s.message = format!(
                "a autorização não foi concluída{exit_note}. {}",
                if raw.is_empty() {
                    "Tente novamente.".to_string()
                } else {
                    raw
                }
            );
            s.finished_at = util::now_secs();
        });
        lock(runtime()).controls.remove(&session_id);
        return;
    };

    let result = configure_oauth_remote(&bin, &remote, &rtype, &token);
    match result {
        Ok(()) => {
            let _ = set_meta_entry(
                &remote,
                CloudMetaEntry {
                    label: label.clone(),
                    email: String::new(),
                    provider: provider.clone(),
                    provider_label: provider_label.clone(),
                    added_at: util::now_secs(),
                },
            );
            update_session(&session_id, |s| {
                s.status = "success".into();
                s.message = "Conta conectada com sucesso".into();
                s.account_id = format!("rclone:{remote}");
                s.finished_at = util::now_secs();
            });
        }
        Err(err) => {
            update_session(&session_id, |s| {
                s.status = "error".into();
                s.message = err;
                s.finished_at = util::now_secs();
            });
        }
    }
    lock(runtime()).controls.remove(&session_id);
}

pub fn oauth_start(provider_raw: &str, label_raw: &str) -> Result<OAuthSession, String> {
    let (provider, rtype, provider_label, prefix) = match provider_raw.trim().to_lowercase().as_str() {
        "gdrive" | "drive" | "google" => ("gdrive", "drive", "Google Drive", "wpcore_drive_"),
        "onedrive" => ("onedrive", "onedrive", "OneDrive", "wpcore_onedrive_"),
        "dropbox" => ("dropbox", "dropbox", "Dropbox", "wpcore_dropbox_"),
        _ => {
            return Err(
                "Provedor OAuth não suportado. Use Google Drive, OneDrive ou Dropbox.".into(),
            )
        }
    };
    let bin = rclone_bin().ok_or_else(rclone_missing_message)?;
    let dump = config_dump_with(&bin)?;
    let label = clean_label(label_raw, provider_label);
    let remote = unique_remote_name(prefix, &dump);
    let now = util::now_secs();
    let session_id = {
        let mut rt = lock(runtime());
        rt.counter += 1;
        let id = format!("oa_{}_{}_{}", rt.counter, now, std::process::id());
        if let Some(previous) = rt.oauth.as_ref() {
            if prev_is_active(&previous.status) {
                if let Some(flag) = rt.controls.get(&previous.id) {
                    flag.store(true, Ordering::Relaxed);
                }
            }
        }
        rt.oauth = Some(OAuthSession {
            id: id.clone(),
            provider: provider.to_string(),
            provider_label: provider_label.to_string(),
            remote: remote.clone(),
            label: label.clone(),
            status: "starting".into(),
            auth_url: String::new(),
            message: "Iniciando autorização…".into(),
            account_id: String::new(),
            browser_opened: false,
            started_at: now,
            finished_at: 0,
        });
        rt.controls.insert(id.clone(), Arc::new(AtomicBool::new(false)));
        id
    };
    let cancel = lock(runtime())
        .controls
        .get(&session_id)
        .cloned()
        .unwrap_or_else(|| Arc::new(AtomicBool::new(false)));
    let session = lock(runtime()).oauth.clone().expect("sessão recém-criada");
    let worker_id = session_id.clone();
    let worker_bin = bin.clone();
    let worker_remote = remote.clone();
    let worker_type = rtype.to_string();
    let worker_provider_label = provider_label.to_string();
    let worker_provider = provider.to_string();
    let worker_label = label.clone();
    let _ = std::thread::Builder::new()
        .name("wpcore-cloud-oauth".into())
        .spawn(move || {
            oauth_worker(
                worker_id,
                worker_bin,
                worker_remote,
                worker_type,
                worker_provider_label,
                worker_label,
                worker_provider,
                cancel,
            );
        });
    Ok(session)
}

fn prev_is_active(status: &str) -> bool {
    status == "starting" || status == "waiting"
}

pub fn oauth_status(id: &str) -> Result<OAuthSession, String> {
    let rt = lock(runtime());
    match rt.oauth.as_ref() {
        Some(session) if session.id == id => Ok(session.clone()),
        _ => Err("sessão de autorização não encontrada ou expirada".into()),
    }
}

pub fn oauth_cancel(id: &str) -> Result<(), String> {
    let rt = lock(runtime());
    let Some(session) = rt.oauth.as_ref() else {
        return Ok(());
    };
    if session.id != id {
        return Ok(());
    }
    if let Some(flag) = rt.controls.get(id) {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}

pub fn oauth_open_url(id: &str) -> Result<(), String> {
    let rt = lock(runtime());
    let Some(session) = rt.oauth.as_ref() else {
        return Err("sessão de autorização não encontrada".into());
    };
    if session.id != id {
        return Err("sessão de autorização não encontrada".into());
    }
    if session.auth_url.is_empty() {
        return Err("o link de autorização ainda não foi gerado; aguarde um instante".into());
    }
    open_browser(&session.auth_url)
}

// ---------------------------------------------------------------------------
// Nextcloud / WebDAV
// ---------------------------------------------------------------------------

fn encode_path_segment(text: &str) -> String {
    let mut out = String::new();
    for byte in text.as_bytes() {
        match *byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*byte as char)
            }
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

fn validate_http_url(url: &str) -> Result<(), String> {
    if url.is_empty() || url.len() > 2048 {
        return Err("informe uma URL válida (até 2048 caracteres)".into());
    }
    if url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("a URL não pode conter espaços ou caracteres de controle".into());
    }
    let rest = if let Some(rest) = url.strip_prefix("https://") {
        rest
    } else if let Some(rest) = url.strip_prefix("http://") {
        rest
    } else {
        return Err("a URL deve começar com http:// ou https://".into());
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = authority.rsplit('@').next().unwrap_or(authority);
    let host_only = host.split(':').next().unwrap_or("");
    if host_only.is_empty() || host_only.starts_with('.') || host_only.ends_with('.') {
        return Err("a URL não contém um servidor válido".into());
    }
    if !host_only
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '[' || c == ']' || c == ':')
    {
        return Err("o servidor da URL contém caracteres inválidos".into());
    }
    Ok(())
}

pub fn add_webdav(
    label_raw: &str,
    url_raw: &str,
    user_raw: &str,
    pass: &str,
    vendor_raw: &str,
) -> Result<CloudAccount, String> {
    let bin = rclone_bin().ok_or_else(rclone_missing_message)?;
    let dump = config_dump_with(&bin)?;

    let vendor_key = vendor_raw.trim().to_lowercase();
    let is_nextcloud = match vendor_key.as_str() {
        "nextcloud" | "owncloud" => true,
        "" | "webdav" | "other" => false,
        _ => return Err("tipo de servidor WebDAV inválido".into()),
    };
    let vendor = if is_nextcloud { "nextcloud" } else { "other" };

    let url_trimmed = url_raw.trim();
    if url_trimmed.is_empty() {
        return Err("informe o endereço do servidor (URL)".into());
    }
    let user = user_raw.trim().to_string();
    if user.len() > 256 || user.chars().any(|c| c.is_control()) {
        return Err("usuário inválido".into());
    }
    if pass.len() > 2048 || pass.contains('\0') {
        return Err("senha inválida".into());
    }
    if user.contains('/') || user.contains('\\') {
        return Err("o usuário não pode conter / ou \\".into());
    }
    if pass.chars().any(|c| c.is_control()) {
        return Err("a senha não pode conter quebras de linha ou caracteres de controle".into());
    }
    if is_nextcloud && user.is_empty() {
        return Err("informe o usuário do Nextcloud/ownCloud".into());
    }

    let mut final_url = if is_nextcloud {
        let base = url_trimmed.trim_end_matches('/');
        if url_trimmed.contains("remote.php/") {
            url_trimmed.to_string()
        } else {
            format!("{base}/remote.php/dav/files/{}/", encode_path_segment(&user))
        }
    } else {
        url_trimmed.to_string()
    };
    validate_http_url(&final_url)?;
    if !final_url.ends_with('/') && !final_url.contains('?') {
        final_url.push('/');
    }

    let provider = if is_nextcloud { "nextcloud" } else { "webdav" };
    let provider_label = if is_nextcloud { "Nextcloud" } else { "WebDAV" };
    let label = clean_label(label_raw, provider_label);
    let prefix = if is_nextcloud {
        "wpcore_nextcloud_"
    } else {
        "wpcore_webdav_"
    };
    let remote = unique_remote_name(prefix, &dump);

    let args: Vec<String> = vec![
        "config".into(),
        "create".into(),
        "--obscure".into(),
        "--non-interactive".into(),
        "--".into(),
        remote.clone(),
        "webdav".into(),
        "url".into(),
        final_url.clone(),
        "vendor".into(),
        vendor.into(),
        "user".into(),
        user.clone(),
        "pass".into(),
        pass.to_string(),
    ];
    let out = run_rclone_out(&bin, &args, 20)?;
    if !out.status.success() {
        delete_rclone_remote(&bin, &remote);
        return Err(format!(
            "não foi possível salvar a conta WebDAV: {}",
            summarize_output(&out)
        ));
    }
    let after = config_dump_with(&bin)?;
    if !after.contains_key(&remote) {
        delete_rclone_remote(&bin, &remote);
        return Err(format!(
            "o rclone não salvou a conta WebDAV: {}",
            summarize_output(&out)
        ));
    }

    if let Err(detail) = test_rclone_remote(&bin, &remote) {
        delete_rclone_remote(&bin, &remote);
        return Err(format!(
            "não foi possível conectar ao servidor WebDAV: {detail}. Verifique endereço, usuário e senha."
        ));
    }

    let _ = set_meta_entry(
        &remote,
        CloudMetaEntry {
            label: label.clone(),
            email: user.clone(),
            provider: provider.to_string(),
            provider_label: provider_label.to_string(),
            added_at: util::now_secs(),
        },
    );
    let fresh_dump = config_dump_with(&bin)?;
    let meta = load_meta();
    let opts = fresh_dump.get(&remote).cloned().unwrap_or_else(|| json!({}));
    let mut account = build_rclone_account(&remote, &opts, &meta);
    account.label = label;
    account.email = user;
    account.mounted = is_mounted(Path::new(&account.mount_path));
    Ok(account)
}

// ---------------------------------------------------------------------------
// Detecção para capacidades/UI
// ---------------------------------------------------------------------------

pub fn rclone_available() -> bool {
    rclone_bin().is_some()
}
