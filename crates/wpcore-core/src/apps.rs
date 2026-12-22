//! Aba "Apps": lista apenas .deb/.sh instaláveis e esconde os já instalados.
//! Também mantém a lista segura de aplicativos instalados pelo usuário para
//! desinstalação (nunca inclui pacotes/itens do sistema).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::util;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AppCandidate {
    pub name: String,
    pub path: String,
    pub package: String,
    pub version: String,
    pub kind: String,
    pub size: u64,
    pub installed: bool,
    pub description: String,
}

fn installed_registry() -> std::path::PathBuf {
    util::config_dir().join("installed-scripts.json")
}

fn load_registry() -> Vec<String> {
    std::fs::read_to_string(installed_registry())
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
}

fn save_registry(list: &[String]) {
    let _ = util::ensure_dir(&util::config_dir());
    if let Ok(text) = serde_json::to_string_pretty(list) {
        let _ = std::fs::write(installed_registry(), text);
    }
}

pub fn mark_script_installed(path: &Path) {
    let mut list = load_registry();
    let key = path.to_string_lossy().to_string();
    if !list.contains(&key) {
        list.push(key);
        save_registry(&list);
    }
}

fn unmark_script_installed(path: &Path) {
    let key = path.to_string_lossy().to_string();
    let mut list = load_registry();
    let before = list.len();
    list.retain(|p| p != &key);
    if list.len() != before {
        save_registry(&list);
    }
}

/// Registro dos aplicativos instalados pelo usuário (via Wallpcore ou em escopo
/// de usuário). É a única fonte para a lista de desinstalação, garantindo que
/// pacotes e bibliotecas do sistema nunca apareçam.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct InstalledRecord {
    pub name: String,
    pub kind: String, // deb | sh | appimage | flatpak
    pub package: String,
    pub version: String,
    pub path: String,
    pub installed_at: u64,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InstalledApp {
    pub name: String,
    pub path: String,
    pub package: String,
    pub version: String,
    pub kind: String,
    pub size: u64,
    pub source: String, // wallpcore | flatpak-user | appimage-user
}

fn apps_registry() -> PathBuf {
    util::config_dir().join("installed-apps.json")
}

fn load_apps_registry() -> Vec<InstalledRecord> {
    std::fs::read_to_string(apps_registry())
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<InstalledRecord>>(&s).ok())
        .unwrap_or_default()
}

fn save_apps_registry(list: &[InstalledRecord]) {
    let _ = util::ensure_dir(&util::config_dir());
    if let Ok(text) = serde_json::to_string_pretty(list) {
        let _ = std::fs::write(apps_registry(), text);
    }
}

fn mark_installed(record: InstalledRecord) {
    let mut list = load_apps_registry();
    let same = |r: &InstalledRecord| {
        if !record.package.is_empty() && !r.package.is_empty() {
            r.kind == record.kind && r.package == record.package
        } else {
            r.kind == record.kind && r.path == record.path
        }
    };
    list.retain(|r| !same(r));
    list.push(record);
    save_apps_registry(&list);
}

fn remove_installed(kind: &str, package: &str, path: &str) {
    let mut list = load_apps_registry();
    list.retain(|r| {
        let kind_match = r.kind == kind;
        let key_match = if !package.is_empty() && !r.package.is_empty() {
            r.package == package
        } else {
            r.path == path
        };
        !(kind_match && key_match)
    });
    save_apps_registry(&list);
}

fn is_system_package(package: &str) -> bool {
    let pkg = package.trim();
    if pkg.is_empty() || pkg.starts_with("lib") {
        return true;
    }
    let blocked = [
        "systemd", "dpkg", "apt", "bash", "coreutils", "sudo", "policykit-1",
        "ubuntu-minimal", "ubuntu-standard", "ubuntu-desktop", "gnome-shell",
        "grub-common", "network-manager", "init", "login", "base-files", "base-passwd",
        "dash", "util-linux", "mount", "tar", "gzip", "sed", "grep", "findutils",
    ];
    if blocked.iter().any(|b| pkg == *b || pkg.starts_with(&format!("{b}-")) || pkg.starts_with(&format!("{b}:"))) {
        return true;
    }
    let priority = util::run("dpkg-query", &["-W", "-f=${Priority}", pkg]).unwrap_or_default();
    let priority = priority.trim().to_lowercase();
    if matches!(priority.as_str(), "required" | "important") {
        return true;
    }
    let essential = util::run("dpkg-query", &["-W", "-f=${Essential}", pkg]).unwrap_or_default();
    essential.trim().eq_ignore_ascii_case("yes")
}

fn scan_user_appimages(home: &Path, out: &mut Vec<InstalledApp>, seen: &mut Vec<String>) {
    let dirs = [
        home.join("Applications"),
        home.join("AppImages"),
        home.join("Apps"),
        home.join("bin"),
        home.join(".local/bin"),
    ];
    for dir in dirs {
        if !dir.is_dir() {
            continue;
        }
        for item in walkdir::WalkDir::new(&dir)
            .max_depth(2)
            .follow_links(false)
            .into_iter()
            .flatten()
        {
            if !item.file_type().is_file() {
                continue;
            }
            let name = item.file_name().to_string_lossy().to_string();
            if !name.to_lowercase().ends_with(".appimage") {
                continue;
            }
            let path = item.path().to_string_lossy().to_string();
            if seen.contains(&path) {
                continue;
            }
            seen.push(path.clone());
            out.push(InstalledApp {
                name,
                path,
                package: String::new(),
                version: String::new(),
                kind: "appimage".into(),
                size: item.metadata().map(|m| m.len()).unwrap_or(0),
                source: "appimage-user".into(),
            });
        }
    }
}

fn scan_user_flatpaks(out: &mut Vec<InstalledApp>, seen: &mut Vec<String>) {
    if util::which("flatpak").is_none() {
        return;
    }
    let Ok(text) = util::run(
        "flatpak",
        &["list", "--app", "--columns=application,name,version,installation"],
    ) else {
        return;
    };
    for line in text.lines() {
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 4 {
            continue;
        }
        let app_id = cols[0].trim();
        let installation = cols[3].trim();
        if app_id.is_empty() || installation != "user" {
            continue;
        }
        let key = format!("flatpak:{app_id}");
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        out.push(InstalledApp {
            name: cols[1].trim().to_string(),
            path: String::new(),
            package: app_id.to_string(),
            version: cols[2].trim().to_string(),
            kind: "flatpak".into(),
            size: 0,
            source: "flatpak-user".into(),
        });
    }
}

/// Lista somente aplicativos instalados pelo usuário (nunca itens do sistema).
pub fn scan_installed() -> Vec<InstalledApp> {
    let mut out = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    let registry = load_apps_registry();
    for rec in &registry {
        match rec.kind.as_str() {
            "deb" => {
                if rec.package.is_empty() || !is_deb_installed(&rec.package) {
                    continue;
                }
                let key = format!("deb:{}", rec.package);
                if seen.contains(&key) {
                    continue;
                }
                seen.push(key);
                out.push(InstalledApp {
                    name: if rec.name.is_empty() { rec.package.clone() } else { rec.name.clone() },
                    path: rec.path.clone(),
                    package: rec.package.clone(),
                    version: rec.version.clone(),
                    kind: "deb".into(),
                    size: 0,
                    source: "wallpcore".into(),
                });
            }
            "sh" => {
                if rec.path.is_empty() {
                    continue;
                }
                let key = format!("sh:{}", rec.path);
                if seen.contains(&key) {
                    continue;
                }
                seen.push(key);
                let meta = std::fs::metadata(&rec.path).ok();
                out.push(InstalledApp {
                    name: if rec.name.is_empty() {
                        Path::new(&rec.path)
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_else(|| rec.path.clone())
                    } else {
                        rec.name.clone()
                    },
                    path: rec.path.clone(),
                    package: String::new(),
                    version: rec.version.clone(),
                    kind: "sh".into(),
                    size: meta.map(|m| m.len()).unwrap_or(0),
                    source: "wallpcore".into(),
                });
            }
            "appimage" => {
                if rec.path.is_empty() || !Path::new(&rec.path).is_file() {
                    continue;
                }
                let key = format!("appimage:{}", rec.path);
                if seen.contains(&key) {
                    continue;
                }
                seen.push(key);
                let meta = std::fs::metadata(&rec.path).ok();
                out.push(InstalledApp {
                    name: if rec.name.is_empty() {
                        Path::new(&rec.path)
                            .file_name()
                            .map(|n| n.to_string_lossy().to_string())
                            .unwrap_or_else(|| rec.path.clone())
                    } else {
                        rec.name.clone()
                    },
                    path: rec.path.clone(),
                    package: String::new(),
                    version: rec.version.clone(),
                    kind: "appimage".into(),
                    size: meta.map(|m| m.len()).unwrap_or(0),
                    source: "wallpcore".into(),
                });
            }
            _ => {}
        }
    }
    scan_user_flatpaks(&mut out, &mut seen);
    scan_user_appimages(&util::home(), &mut out, &mut seen);
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

/// Desinstala somente aplicativos do usuário (pacotes .deb registrados com origem
/// segura, flatpaks do escopo do usuário, AppImages em pastas do usuário e
/// registros de scripts instalados pelo Wallpcore).
pub fn uninstall(kind: &str, package: &str, path: &str) -> Result<String, String> {
    match kind {
        "deb" => {
            let pkg = package.trim();
            if pkg.is_empty() {
                return Err("pacote Debian não informado".into());
            }
            if is_system_package(pkg) {
                return Err("por segurança, pacotes do sistema e bibliotecas não podem ser desinstalados por aqui".into());
            }
            if !is_deb_installed(pkg) {
                return Err(format!("o pacote {pkg} não está instalado"));
            }
            if util::which("pkexec").is_none() {
                return Err("pkexec não encontrado (instale policykit-1)".into());
            }
            let out = util::run("pkexec", &["dpkg", "-r", pkg])?;
            remove_installed("deb", pkg, path);
            Ok(format!("Pacote {pkg} desinstalado.\n{out}"))
        }
        "flatpak" => {
            let app_id = package.trim();
            if app_id.is_empty() {
                return Err("aplicativo Flatpak não informado".into());
            }
            if util::which("flatpak").is_none() {
                return Err("flatpak não encontrado".into());
            }
            let out = util::run("flatpak", &["uninstall", "-y", "--user", app_id])?;
            remove_installed("flatpak", app_id, path);
            Ok(format!("Flatpak {app_id} desinstalado do usuário.\n{out}"))
        }
        "appimage" => {
            let p = Path::new(path);
            if path.trim().is_empty() || !p.is_file() {
                return Err("arquivo AppImage não encontrado".into());
            }
            let home = util::home();
            if !util::is_within(&home, p) {
                return Err("por segurança, só é possível remover AppImages dentro da pasta do usuário".into());
            }
            let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            if !name.to_lowercase().ends_with(".appimage") {
                return Err("o arquivo não é um AppImage".into());
            }
            std::fs::remove_file(p).map_err(|e| format!("falha ao remover {}: {e}", p.display()))?;
            // Remove atalhos .desktop do usuário que apontem para este AppImage.
            let apps_dir = home.join(".local/share/applications");
            if let Ok(read) = std::fs::read_dir(&apps_dir) {
                for entry in read.flatten() {
                    let dp = entry.path();
                    if dp.extension().map(|e| e == "desktop").unwrap_or(false) {
                        if let Ok(text) = std::fs::read_to_string(&dp) {
                            if text.contains(path) {
                                let _ = std::fs::remove_file(&dp);
                            }
                        }
                    }
                }
            }
            remove_installed("appimage", "", path);
            Ok(format!("AppImage {name} removido."))
        }
        "sh" => {
            if path.trim().is_empty() {
                return Err("script não informado".into());
            }
            let p = Path::new(path);
            unmark_script_installed(p);
            remove_installed("sh", "", path);
            Ok("Registro do script removido. Arquivos que o script instalou no sistema não foram alterados.".into())
        }
        other => Err(format!("tipo de aplicativo não suportado para desinstalação: {other}")),
    }
}

pub fn deb_package(path: &Path) -> (String, String) {
    let file = path.to_string_lossy().to_string();
    let out = util::run("dpkg-deb", &["-f", &file, "Package", "Version"]).unwrap_or_default();
    let mut package = String::new();
    let mut version = String::new();
    for line in out.lines() {
        if let Some(v) = line.strip_prefix("Package:") {
            package = v.trim().to_string();
        } else if let Some(v) = line.strip_prefix("Version:") {
            version = v.trim().to_string();
        }
    }
    (package, version)
}

pub fn is_deb_installed(package: &str) -> bool {
    if package.is_empty() {
        return false;
    }
    let out = util::run("dpkg-query", &["-W", "-f=${Status}", package]).unwrap_or_default();
    out.contains("install ok installed")
}

/// Examina uma lista de caminhos e devolve só os .deb/.sh que podem ser instalados.
pub fn scan_candidates(paths: &[String]) -> Vec<AppCandidate> {
    let registry = load_registry();
    let mut out = Vec::new();
    for raw in paths {
        let path = Path::new(raw);
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let lower = name.to_lowercase();
        if lower.ends_with(".deb") {
            let (package, version) = deb_package(path);
            let installed = is_deb_installed(&package);
            if installed {
                continue;
            }
            out.push(AppCandidate {
                name,
                path: raw.clone(),
                package,
                version,
                kind: "deb".into(),
                size: std::fs::metadata(path).map(|m| m.len()).unwrap_or(0),
                installed,
                description: "Pacote Debian".into(),
            });
        } else if lower.ends_with(".sh") {
            let installed = registry.iter().any(|p| p == raw);
            if installed {
                continue;
            }
            out.push(AppCandidate {
                name,
                path: raw.clone(),
                package: String::new(),
                version: String::new(),
                kind: "sh".into(),
                size: std::fs::metadata(path).map(|m| m.len()).unwrap_or(0),
                installed,
                description: "Script de instalação".into(),
            });
        }
    }
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

/// Instala com pkexec (pede senha na janela do PolicyKit). Devolve a saída.
pub fn install(candidate: &AppCandidate) -> Result<String, String> {
    let path = Path::new(&candidate.path);
    if !path.exists() {
        return Err("arquivo não encontrado".into());
    }
    if candidate.kind == "deb" {
        if util::which("pkexec").is_none() {
            return Err("pkexec não encontrado (instale policykit-1)".into());
        }
        let out = util::run("pkexec", &["dpkg", "-i", candidate.path.as_str()])?;
        let (package, version) = deb_package(path);
        mark_installed(InstalledRecord {
            name: candidate.name.clone(),
            kind: "deb".into(),
            package,
            version,
            path: candidate.path.clone(),
            installed_at: util::now_secs(),
        });
        Ok(format!("Pacote instalado.\n{out}"))
    } else {
        // Scripts: executa com bash via pkexec, preservando o diretório do arquivo.
        let dir = path.parent().unwrap_or_else(|| Path::new("/"));
        let out = std::process::Command::new("pkexec")
            .arg("bash")
            .arg(path)
            .current_dir(dir)
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            mark_script_installed(path);
            mark_installed(InstalledRecord {
                name: candidate.name.clone(),
                kind: "sh".into(),
                package: String::new(),
                version: String::new(),
                path: candidate.path.clone(),
                installed_at: util::now_secs(),
            });
            Ok(String::from_utf8_lossy(&out.stdout).to_string())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).to_string())
        }
    }
}
