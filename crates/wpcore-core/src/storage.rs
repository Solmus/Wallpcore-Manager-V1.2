//! Detecção de armazenamentos (discos, NVMe, SSD, HD, USB, SD card) e locais.

use std::path::Path;

use serde::Serialize;
use serde_json::Value;

use crate::util;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Storage {
    pub name: String,
    pub label: String,
    pub model: String,
    pub mount: String,
    pub fstype: String,
    pub kind: String,
    pub size: u64,
    pub used: u64,
    pub free: u64,
    pub removable: bool,
    pub readonly: bool,
    /// URI GIO do dispositivo (ex.: mtp://Xiaomi_POCO_X5_Pro_5G_...), usada para montar.
    pub uri: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    pub id: String,
    pub label: String,
    pub path: String,
    pub icon: String,
    pub kind: String,
    pub detail: String,
}

pub fn list_storages() -> Vec<Storage> {
    let mut out = Vec::new();
    let json = util::run(
        "lsblk",
        &[
            "-J",
            "-b",
            "-o",
            "NAME,PATH,MODEL,SIZE,TYPE,FSTYPE,MOUNTPOINTS,LABEL,RO,RM",
        ],
    )
    .ok()
    .and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let Some(json) = json else {
        return out;
    };
    let Some(devices) = json.get("blockdevices").and_then(|d| d.as_array()) else {
        return out;
    };
    for dev in devices {
        collect(dev, &mut out);
    }
    append_portable_devices(&mut out);
    out
}

fn collect(dev: &Value, out: &mut Vec<Storage>) {
    let kind_raw = str_of(dev, "type");
    if kind_raw == "loop" || kind_raw == "rom" {
        return;
    }
    let fstype = str_of(dev, "fstype");
    if fstype == "squashfs" || fstype == "swap" {
        return;
    }
    let mount = dev
        .get("mountpoints")
        .and_then(|m| m.as_array())
        .and_then(|arr| arr.iter().find_map(|v| v.as_str()))
        .unwrap_or("")
        .to_string();
    let name = str_of(dev, "name");
    if kind_raw == "part" || kind_raw == "disk" {
        if !mount.is_empty() && mount != "[SWAP]" {
            let (total, used, free) = df(&mount);
            let label = {
                let l = str_of(dev, "label");
                if l.is_empty() { name.clone() } else { l }
            };
            let removable = dev.get("rm").and_then(|v| v.as_bool()).unwrap_or(false)
                || name.starts_with("mmcblk")
                || name.starts_with("sd");
            let kind = if name.starts_with("nvme") {
                "nvme"
            } else if name.starts_with("mmcblk") {
                "sdcard"
            } else if removable {
                "usb"
            } else if kind_raw == "disk" {
                "disk"
            } else {
                "part"
            };
            out.push(Storage {
                name: name.clone(),
                label,
                model: str_of(dev, "model"),
                mount,
                fstype,
                kind: kind.to_string(),
                size: total,
                used,
                free,
                removable,
                readonly: dev.get("ro").and_then(|v| v.as_bool()).unwrap_or(false),
                uri: String::new(),
            });
        }
    }
    if let Some(children) = dev.get("children").and_then(|c| c.as_array()) {
        for child in children {
            collect(child, out);
        }
    }
}

fn str_of(dev: &Value, key: &str) -> String {
    dev.get(key)
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string()
}

// ---------------------------------------------------------------------------
// Dispositivos portáteis (MTP/PTP/AFC): celulares, tablets, câmeras, iPhone
// ---------------------------------------------------------------------------

const PHONE_VENDORS: &[&str] = &[
    "18d1", // Google / Android (inclui Xiaomi, Motorola, OnePlus etc. em modo Android)
    "2717", // Xiaomi
    "04e8", // Samsung
    "22b8", // Motorola
    "12d1", // Huawei
    "2a70", // OnePlus / Realme / Oppo
    "22d9", // Oppo / Realme
    "2d95", // Vivo
    "0fce", // Sony
    "1004", // LG
    "0bb4", // HTC
    "19d2", // ZTE
    "0b05", // Asus
    "0421", // Nokia
    "05c6", // Qualcomm Android
    "1ebf", // Meizu
    "0e8d", // MediaTek Android
    "2a96", // Essential / Android
    "17ef", // Lenovo
];

fn read_trim(path: &Path) -> String {
    std::fs::read_to_string(path)
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

fn normalize_label(value: &str) -> String {
    value
        .to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

fn sanitize_usb_part(value: &str) -> String {
    value
        .trim()
        .chars()
        .map(|c| if c.is_whitespace() { '_' } else { c })
        .collect()
}

/// Descreve dispositivos USB Android/iPhone via sysfs, mesmo quando ainda não
/// há volume MTP montado no gvfs (ex.: celular recém-conectado).
fn udev_phone_devices() -> Vec<Storage> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir("/sys/bus/usb/devices") else {
        return out;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        let id_vendor = read_trim(&dir.join("idVendor"));
        if id_vendor.is_empty() || id_vendor == "1d6b" {
            continue;
        }
        let is_apple = id_vendor == "05ac";
        if !is_apple && !PHONE_VENDORS.contains(&id_vendor.as_str()) {
            continue;
        }
        let manufacturer = {
            let m = read_trim(&dir.join("manufacturer"));
            if m.is_empty() { "Android".to_string() } else { m }
        };
        let product = {
            let p = read_trim(&dir.join("product"));
            if p.is_empty() { "Dispositivo USB".to_string() } else { p }
        };
        let serial = read_trim(&dir.join("serial"));
        // Alguns aparelhos em modo "somente carga" não expõem serial confiável.
        let host = if serial.is_empty() {
            format!(
                "{}_{}",
                sanitize_usb_part(&manufacturer),
                sanitize_usb_part(&product)
            )
        } else {
            format!(
                "{}_{}_{}",
                sanitize_usb_part(&manufacturer),
                sanitize_usb_part(&product),
                sanitize_usb_part(&serial)
            )
        };
        let scheme = if is_apple { "afc" } else { "mtp" };
        let fstype = if is_apple { "AFC" } else { "MTP" };
        let model = if is_apple {
            format!("{manufacturer} · USB (confie neste computador)")
        } else {
            format!("{manufacturer} · USB (ative Transferência de arquivos)")
        };
        out.push(Storage {
            name: format!("{scheme}:{host}"),
            label: product,
            model,
            mount: String::new(),
            fstype: fstype.to_string(),
            kind: "mtp".to_string(),
            size: 0,
            used: 0,
            free: 0,
            removable: true,
            readonly: false,
            uri: format!("{scheme}://{host}/"),
        });
    }
    out
}

fn find_gvfs_mount_path(scheme: &str, uri: &str) -> String {
    let gvfs = util::runtime_dir().join("gvfs");
    let host = uri
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or("")
        .trim_matches('/');
    let mut fallback: Option<String> = None;
    if let Ok(read) = std::fs::read_dir(&gvfs) {
        for entry in read.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with(&format!("{scheme}:")) {
                continue;
            }
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let path_str = path.to_string_lossy().to_string();
            if host.is_empty() || name.contains(host) {
                return path_str;
            }
            if fallback.is_none() {
                fallback = Some(path_str);
            }
        }
    }
    if host.is_empty() {
        fallback.unwrap_or_default()
    } else {
        String::new()
    }
}

fn find_any_gvfs_mount_path(scheme: &str) -> String {
    let gvfs = util::runtime_dir().join("gvfs");
    if let Ok(read) = std::fs::read_dir(&gvfs) {
        for entry in read.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with(&format!("{scheme}:")) && entry.path().is_dir() {
                return entry.path().to_string_lossy().to_string();
            }
        }
    }
    String::new()
}

fn extract_gio_uri(line: &str) -> Option<String> {
    for scheme in ["mtp://", "gphoto2://", "afc://"] {
        if let Some(pos) = line.find(scheme) {
            let rest = &line[pos..];
            let end = rest
                .find(|c: char| c == '\'' || c == '"' || c == ')' || c == ',' || c.is_whitespace())
                .unwrap_or(rest.len());
            let uri = rest[..end].trim().to_string();
            if !uri.is_empty() {
                return Some(uri);
            }
        }
    }
    None
}

struct GioVolume {
    name: String,
    monitor: String,
    uri: String,
    mount_uri: Option<String>,
}

impl GioVolume {
    fn into_storage(self, udev_phones: &[Storage]) -> Option<Storage> {
        let mon = self.monitor.to_lowercase();
        let (scheme, fstype, model) = if mon.contains("mtp") {
            ("mtp", "MTP", "Celular / dispositivo USB (MTP)")
        } else if mon.contains("gphoto") {
            ("gphoto2", "PTP", "Câmera digital (PTP)")
        } else if mon.contains("afc") {
            ("afc", "AFC", "iPhone / iPad (AFC)")
        } else {
            return None;
        };
        let mut uri = self.uri.trim().to_string();
        if uri.is_empty() {
            if let Some(mu) = self.mount_uri.as_deref() {
                if mu.starts_with(&format!("{scheme}://")) {
                    uri = mu.to_string();
                }
            }
        }
        if uri.is_empty() {
            let norm_name = normalize_label(&self.name);
            if let Some(dev) = udev_phones
                .iter()
                .find(|d| normalize_label(&d.label) == norm_name)
            {
                uri = dev.uri.clone();
            }
        }
        let mount_uri = self.mount_uri.as_deref().unwrap_or("");
        let mounted = mount_uri.starts_with(&format!("{scheme}://"));
        let mount = if mounted {
            find_gvfs_mount_path(
                scheme,
                if mount_uri.starts_with(&format!("{scheme}://")) {
                    mount_uri
                } else {
                    &uri
                },
            )
        } else {
            String::new()
        };
        // Se o gvfs já tem a pasta montada, aproveita para abrir direto.
        let mount = if mount.is_empty() && !uri.is_empty() {
            find_gvfs_mount_path(scheme, &uri)
        } else {
            mount
        };
        let (size, used, free) = if mount.is_empty() {
            (0, 0, 0)
        } else {
            df(&mount)
        };
        let label = if self.name.is_empty() {
            pretty_host_label(&uri)
        } else {
            self.name
        };
        let name = uri
            .split_once("://")
            .map(|(_, rest)| format!("{scheme}:{}", rest.trim_matches('/')))
            .unwrap_or_else(|| format!("{scheme}:{}", label));
        Some(Storage {
            name,
            label,
            model: model.to_string(),
            mount,
            fstype: fstype.to_string(),
            kind: "mtp".to_string(),
            size,
            used,
            free,
            removable: true,
            readonly: false,
            uri,
        })
    }
}

fn pretty_host_label(uri: &str) -> String {
    let host = uri
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(uri)
        .trim_matches('/');
    let raw = host.replace("_", " ");
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        "Dispositivo USB".to_string()
    } else {
        collapsed
    }
}

fn parse_gio_portable_volumes(text: &str) -> Vec<Storage> {
    let udev_phones = udev_phone_devices();
    let mut out = Vec::new();
    let mut current: Option<GioVolume> = None;
    let finalize = |cur: Option<GioVolume>, out: &mut Vec<Storage>| {
        if let Some(vol) = cur {
            if let Some(storage) = vol.into_storage(&udev_phones) {
                out.push(storage);
            }
        }
    };
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with("Drive(") {
            finalize(current.take(), &mut out);
            continue;
        }
        if line.starts_with("Volume(") && line.contains("): ") {
            finalize(current.take(), &mut out);
            let name = line
                .split_once("): ")
                .map(|(_, rest)| rest.trim().to_string())
                .unwrap_or_default();
            current = Some(GioVolume {
                name,
                monitor: String::new(),
                uri: String::new(),
                mount_uri: None,
            });
            continue;
        }
        let Some(vol) = current.as_mut() else {
            continue;
        };
        if line.starts_with("Type:") {
            if let Some(start) = line.find('(') {
                let end = line[start + 1..]
                    .find(')')
                    .map(|i| start + 1 + i)
                    .unwrap_or(line.len());
                vol.monitor = line[start + 1..end].to_string();
            }
        }
        if line.contains("Mount(") && line.contains("->") {
            let target = line
                .split_once("->")
                .map(|(_, rest)| rest.trim().to_string())
                .unwrap_or_default();
            if target.starts_with("mtp://")
                || target.starts_with("gphoto2://")
                || target.starts_with("afc://")
            {
                vol.mount_uri = Some(target);
                continue;
            }
        }
        if let Some(uri) = extract_gio_uri(line) {
            if vol.uri.is_empty() {
                vol.uri = uri;
            }
        }
    }
    finalize(current.take(), &mut out);
    out
}

fn append_portable_devices(out: &mut Vec<Storage>) {
    let mut found: Vec<Storage> = Vec::new();
    if util::which("gio").is_some() {
        if let Ok(text) = util::run("gio", &["mount", "-li"]) {
            found.extend(parse_gio_portable_volumes(&text));
        }
    }
    // Fallback: montagens gvfs ativas em /run/user/<uid>/gvfs.
    if let Ok(read) = std::fs::read_dir(util::runtime_dir().join("gvfs")) {
        for entry in read.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            let Some((scheme, rest)) = name.split_once(':') else {
                continue;
            };
            if !matches!(scheme, "mtp" | "gphoto2" | "afc") {
                continue;
            }
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let mount = path.to_string_lossy().to_string();
            if found.iter().any(|s| s.mount == mount) {
                continue;
            }
            let host = rest.strip_prefix("host=").unwrap_or(rest);
            let fstype = match scheme {
                "mtp" => "MTP",
                "gphoto2" => "PTP",
                "afc" => "AFC",
                _ => "USB",
            };
            let uri = format!("{scheme}://{host}/");
            let (size, used, free) = df(&mount);
            found.push(Storage {
                name: format!("{scheme}:{host}"),
                label: pretty_host_label(&uri),
                model: format!("Dispositivo USB ({fstype})"),
                mount,
                fstype: fstype.to_string(),
                kind: "mtp".to_string(),
                size,
                used,
                free,
                removable: true,
                readonly: false,
                uri,
            });
        }
    }
    // Aparelhos USB detectados via sysfs (aparecem mesmo antes de montar em MTP).
    for dev in udev_phone_devices() {
        let norm = normalize_label(&dev.label);
        let serial = dev
            .uri
            .rsplit('/')
            .next()
            .unwrap_or("")
            .to_lowercase();
        let serial_part = serial.rsplit('_').next().unwrap_or("").to_string();
        let already = found.iter().any(|s| {
            let existing = normalize_label(&s.label);
            (!norm.is_empty() && (existing == norm || existing.contains(&norm) || norm.contains(&existing)))
                || (!serial_part.is_empty()
                    && (s.uri.to_lowercase().contains(&serial_part)
                        || s.mount.to_lowercase().contains(&serial_part)))
        });
        if !already {
            found.push(dev);
        }
    }
    for item in found {
        let duplicate = out.iter().any(|s| {
            s.mount == item.mount && s.mount != ""
                || (!item.uri.is_empty() && s.uri == item.uri)
                || normalize_label(&s.label) == normalize_label(&item.label)
                    && (s.kind == "mtp" || item.kind == "mtp")
        });
        if !duplicate {
            out.push(item);
        }
    }
}

/// Monta um volume GIO portátil (MTP/PTP/AFC) e devolve o caminho no gvfs.
pub fn mount_uri(uri: &str) -> Result<String, String> {
    let uri = uri.trim();
    if !(uri.starts_with("mtp://") || uri.starts_with("gphoto2://") || uri.starts_with("afc://")) {
        return Err("Dispositivo inválido para montagem".into());
    }
    let scheme = uri.split_once("://").map(|(s, _)| s).unwrap_or("mtp");
    if util::which("gio").is_none() {
        return Err("Comando 'gio' não encontrado no sistema".into());
    }
    let existing = find_gvfs_mount_path(scheme, uri);
    if !existing.is_empty() && Path::new(&existing).is_dir() {
        return Ok(existing);
    }
    let result = if util::which("timeout").is_some() {
        util::run("timeout", &["15", "gio", "mount", uri])
    } else {
        util::run("gio", &["mount", uri])
    };
    for _ in 0..25 {
        let found = find_gvfs_mount_path(scheme, uri);
        if !found.is_empty() && Path::new(&found).is_dir() {
            return Ok(found);
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    // Caso o nome da pasta gvfs difira do host da URI, aceita a montagem nova.
    if result.is_ok() {
        let any = find_any_gvfs_mount_path(scheme);
        if !any.is_empty() && Path::new(&any).is_dir() {
            return Ok(any);
        }
    }
    match result {
        Ok(_) => Err(
            "Dispositivo montado, mas a pasta não apareceu em gvfs. Desbloqueie o celular e tente novamente."
                .into(),
        ),
        Err(err) => {
            let detail = err.trim();
            if detail.is_empty() {
                Err("Não foi possível montar o dispositivo. No celular, escolha 'Transferir arquivos' (MTP) e desbloqueie a tela.".into())
            } else {
                Err(format!(
                    "Não foi possível montar o dispositivo. No celular, escolha 'Transferir arquivos' (MTP) e desbloqueie a tela. ({detail})"
                ))
            }
        }
    }
}

/// Retorna (total, usado, livre) em bytes.
pub fn df(path: &str) -> (u64, u64, u64) {
    let Ok(out) = util::run("df", &["-P", "-B1", "--", path]) else {
        return (0, 0, 0);
    };
    let line = out.lines().nth(1).unwrap_or("");
    let cols: Vec<&str> = line.split_whitespace().collect();
    if cols.len() < 4 {
        return (0, 0, 0);
    }
    let total = cols[1].parse().unwrap_or(0);
    let used = cols[2].parse().unwrap_or(0);
    let free = cols[3].parse().unwrap_or(0);
    (total, used, free)
}

/// Locais gerais exibidos no painel esquerdo.
pub fn list_places() -> Vec<Place> {
    let home = util::home();
    let mut places = vec![Place {
        id: "home".into(),
        label: "Início".into(),
        path: home.to_string_lossy().to_string(),
        icon: "home".into(),
        kind: "place".into(),
        detail: "Pasta pessoal".into(),
    }];
    for (id, label, icon, xdg_key, fallback) in [
        ("desktop", "Área de trabalho", "desktop", "XDG_DESKTOP_DIR", "Desktop"),
        ("documents", "Documentos", "document", "XDG_DOCUMENTS_DIR", "Documents"),
        ("downloads", "Downloads", "download", "XDG_DOWNLOAD_DIR", "Downloads"),
        ("pictures", "Imagens", "image", "XDG_PICTURES_DIR", "Pictures"),
        ("videos", "Vídeos", "video", "XDG_VIDEOS_DIR", "Videos"),
        ("music", "Músicas", "audio", "XDG_MUSIC_DIR", "Music"),
    ] {
        // Respeita as pastas localizadas do GNOME (~/.config/user-dirs.dirs).
        let dir = crate::gnome::user_dir(xdg_key)
            .or_else(|| dirs::home_dir().map(|h| h.join(fallback)))
            .unwrap_or_else(|| home.join(fallback));
        if dir.exists() {
            places.push(Place {
                id: id.into(),
                label: label.into(),
                path: dir.to_string_lossy().to_string(),
                icon: icon.into(),
                kind: "place".into(),
                detail: String::new(),
            });
        }
    }
    for storage in list_storages() {
        if storage.mount.is_empty() {
            continue;
        }
        if storage.mount == home.to_string_lossy() || storage.mount == "/" {
            continue;
        }
        places.push(Place {
            id: format!("storage:{}", storage.name),
            label: if storage.label.is_empty() {
                storage.name.clone()
            } else {
                storage.label.clone()
            },
            path: storage.mount.clone(),
            icon: match storage.kind.as_str() {
                "usb" => "usb",
                "sdcard" => "sdcard",
                "nvme" => "nvme",
                "mtp" | "phone" => "phone",
                _ => "disk",
            }
            .into(),
            kind: "storage".into(),
            detail: format!("{} · {} livre", storage.fstype, util::human_size(storage.free)),
        });
    }
    places
}

/// Espaço livre/total do diretório atual para a barra de status.
pub fn disk_usage(path: &Path) -> (u64, u64, u64) {
    df(&path.to_string_lossy())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_mtp_volume_with_activation_root() {
        let text = "Drive(0): POCO X5 Pro 5G\n  Type: GProxyDrive (GProxyVolumeMonitorMTP)\n  Volume(0): Armazenamento interno\n    Type: GProxyVolume (GProxyVolumeMonitorMTP)\n    activation_root=mtp://Xiaomi_POCO_X5_Pro_5G_b54150c5/\n    can_mount=1\n    should_automount=1\nMount(0): Armazenamento interno -> mtp://Xiaomi_POCO_X5_Pro_5G_b54150c5/\n";
        let out = parse_gio_portable_volumes(text);
        assert_eq!(out.len(), 1);
        let s = &out[0];
        assert_eq!(s.kind, "mtp");
        assert_eq!(s.fstype, "MTP");
        assert_eq!(s.label, "Armazenamento interno");
        assert_eq!(s.uri, "mtp://Xiaomi_POCO_X5_Pro_5G_b54150c5/");
        assert!(s.removable);
    }

    #[test]
    fn parse_ptp_mounted_volume_without_activation_root() {
        let text = "Volume(0): Camera Digital\n  Type: GProxyVolume (GProxyVolumeMonitorGPhoto2)\n  Mount(0): Camera Digital -> gphoto2://usb:001,004/\n";
        let out = parse_gio_portable_volumes(text);
        assert_eq!(out.len(), 1);
        let s = &out[0];
        assert_eq!(s.kind, "mtp");
        assert_eq!(s.fstype, "PTP");
        assert_eq!(s.uri, "gphoto2://usb:001,004/");
    }

    #[test]
    fn ignore_non_portable_volumes() {
        let text = "Volume(0): JOG_PROJ\n  Type: GProxyVolume (GProxyVolumeMonitorUDisks2)\n  Mount(0): JOG_PROJ -> file:///run/media/unity/JOG_PROJ\n";
        let out = parse_gio_portable_volumes(text);
        assert!(out.is_empty());
    }

    #[test]
    fn extract_uri_stops_at_delimiters() {
        assert_eq!(
            extract_gio_uri("activation_root=mtp://Xiaomi_POCO_X5_Pro_5G_b54150c5/"),
            Some("mtp://Xiaomi_POCO_X5_Pro_5G_b54150c5/".to_string())
        );
        assert_eq!(extract_gio_uri("file:///tmp/a"), None);
    }

    #[test]
    fn mount_rejects_other_schemes() {
        assert!(mount_uri("file:///tmp/x").is_err());
        assert!(mount_uri("").is_err());
    }
}
