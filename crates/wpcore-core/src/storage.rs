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
    for (id, label, icon, sub) in [
        ("desktop", "Área de trabalho", "desktop", "Desktop"),
        ("documents", "Documentos", "document", "Documents"),
        ("downloads", "Downloads", "download", "Downloads"),
        ("pictures", "Imagens", "image", "Pictures"),
        ("videos", "Vídeos", "video", "Videos"),
        ("music", "Músicas", "audio", "Music"),
    ] {
        let dir = dirs::home_dir().map(|h| h.join(sub)).unwrap_or_else(|| home.join(sub));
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
    // Celulares/tablets conectados via USB (MTP) aparecem como mounts em gvfs.
    let gvfs = util::runtime_dir().join("gvfs");
    if let Ok(read) = std::fs::read_dir(&gvfs) {
        for entry in read.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with("mtp:") || name.starts_with("gphoto2:") {
                places.push(Place {
                    id: format!("gvfs:{name}"),
                    label: name
                        .split(':')
                        .nth(2)
                        .unwrap_or("Dispositivo USB")
                        .replace("%20", " "),
                    path: entry.path().to_string_lossy().to_string(),
                    icon: "phone".into(),
                    kind: "device".into(),
                    detail: "USB / MTP".into(),
                });
            }
        }
    }
    for storage in list_storages() {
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
