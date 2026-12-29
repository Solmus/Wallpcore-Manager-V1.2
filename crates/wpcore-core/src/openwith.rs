//! "Abrir com...": descoberta de aplicativos `.desktop` instalados e abertura
//! de arquivos com o aplicativo escolhido pelo usuário.
//!
//! Usado pelo menu de contexto de arquivos/pastas e pelo seletor de player de
//! mídia (duplo clique em arquivos de áudio e aba Áudio).

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;
use walkdir::WalkDir;

use crate::util;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DesktopApp {
    /// Identificador freedesktop do atalho, ex.: `vlc.desktop` (ou `kde4-foo.desktop`).
    pub id: String,
    pub name: String,
    pub icon: String,
    pub comment: String,
    pub exec: String,
    pub mime_types: Vec<String>,
    pub categories: Vec<String>,
    /// `true` quando o atalho declara suporte ao tipo MIME consultado.
    pub matches: bool,
}

fn xdg_data_home() -> PathBuf {
    std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| util::home().join(".local/share"))
}

fn xdg_data_dirs() -> Vec<PathBuf> {
    let raw = std::env::var("XDG_DATA_DIRS").unwrap_or_default();
    let mut dirs: Vec<PathBuf> = Vec::new();
    let parts: Vec<String> = if raw.trim().is_empty() {
        vec!["/usr/local/share".into(), "/usr/share".into()]
    } else {
        raw.split(':')
            .map(str::trim)
            .filter(|x| !x.is_empty())
            .map(str::to_string)
            .collect()
    };
    for p in parts {
        let pb = PathBuf::from(p);
        if !dirs.contains(&pb) {
            dirs.push(pb);
        }
    }
    dirs
}

fn application_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut push = |p: PathBuf| {
        if p.is_dir() && !dirs.contains(&p) {
            dirs.push(p);
        }
    };
    // Preferência do usuário primeiro (sobrescreve atalhos do sistema com o mesmo id).
    push(xdg_data_home().join("applications"));
    push(xdg_data_home().join("flatpak/exports/share/applications"));
    for d in xdg_data_dirs() {
        push(d.join("applications"));
    }
    push(PathBuf::from("/var/lib/flatpak/exports/share/applications"));
    push(PathBuf::from("/var/lib/snapd/desktop/applications"));
    dirs
}

fn truthy(v: Option<String>) -> bool {
    v.map(|s| {
        let t = s.trim();
        t.eq_ignore_ascii_case("true") || t == "1"
    })
    .unwrap_or(false)
}

fn split_list(raw: &str) -> Vec<String> {
    raw.split(';')
        .map(str::trim)
        .filter(|x| !x.is_empty())
        .map(str::to_string)
        .collect()
}

fn locale_candidates() -> Vec<String> {
    let raw = std::env::var("LC_ALL")
        .ok()
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var("LC_MESSAGES").ok().filter(|v| !v.is_empty()))
        .or_else(|| std::env::var("LANG").ok().filter(|v| !v.is_empty()))
        .unwrap_or_default();
    let base = raw
        .split('.')
        .next()
        .unwrap_or("")
        .split('@')
        .next()
        .unwrap_or("");
    let mut out: Vec<String> = Vec::new();
    if !base.is_empty() && base != "C" && base != "POSIX" {
        out.push(base.to_string());
        if let Some((lang, _)) = base.split_once('_') {
            if !out.iter().any(|x| x == lang) {
                out.push(lang.to_string());
            }
        }
    }
    out
}

fn localized(raw: &[(String, String)], key: &str) -> Option<String> {
    for loc in locale_candidates() {
        let full = format!("{key}[{loc}]");
        if let Some(v) = raw.iter().find(|(k, _)| k == &full).map(|(_, v)| v.clone()) {
            if !v.trim().is_empty() {
                return Some(v);
            }
        }
    }
    None
}

fn parse_desktop(path: &Path, id: &str) -> Option<DesktopApp> {
    let text = std::fs::read_to_string(path).ok()?;
    let mut in_entry = false;
    let mut raw: Vec<(String, String)> = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') {
            in_entry = line == "[Desktop Entry]";
            continue;
        }
        if !in_entry {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            raw.push((k.trim().to_string(), v.trim().to_string()));
        }
    }
    let get = |key: &str| -> Option<String> {
        raw.iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.clone())
    };
    if get("Type").as_deref() != Some("Application") {
        return None;
    }
    if truthy(get("NoDisplay")) || truthy(get("Hidden")) || truthy(get("Terminal")) {
        return None;
    }
    let exec = get("Exec").unwrap_or_default();
    if exec.trim().is_empty() {
        return None;
    }
    let name = localized(&raw, "Name")
        .or_else(|| get("Name"))
        .unwrap_or_default();
    if name.trim().is_empty() {
        return None;
    }
    let comment = localized(&raw, "Comment")
        .or_else(|| localized(&raw, "GenericName"))
        .or_else(|| get("Comment"))
        .or_else(|| get("GenericName"))
        .unwrap_or_default();
    let icon = get("Icon").unwrap_or_default();
    let mime_types = split_list(&get("MimeType").unwrap_or_default());
    let categories = split_list(&get("Categories").unwrap_or_default());
    Some(DesktopApp {
        id: id.to_string(),
        name,
        icon,
        comment,
        exec,
        mime_types,
        categories,
        matches: false,
    })
}

fn desktop_id(base: &Path, file: &Path) -> Option<String> {
    let rel = file.strip_prefix(base).ok()?;
    let parts: Vec<String> = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect();
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("-"))
}

struct AppEntry {
    app: DesktopApp,
    path: PathBuf,
}

fn scan_entries() -> Vec<AppEntry> {
    let mut out: Vec<AppEntry> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for dir in application_dirs() {
        for item in WalkDir::new(&dir)
            .follow_links(false)
            .max_depth(4)
            .into_iter()
            .flatten()
        {
            if !item.file_type().is_file() {
                continue;
            }
            let path = item.path();
            if path.extension().and_then(|e| e.to_str()) != Some("desktop") {
                continue;
            }
            let Some(id) = desktop_id(&dir, path) else {
                continue;
            };
            if !seen.insert(id.clone()) {
                continue;
            }
            let Some(app) = parse_desktop(path, &id) else {
                continue;
            };
            out.push(AppEntry {
                app,
                path: path.to_path_buf(),
            });
        }
    }
    out
}

fn mime_matches(app: &DesktopApp, mime: &str) -> bool {
    let wanted = mime.trim().to_ascii_lowercase();
    if wanted.is_empty() {
        return false;
    }
    app.mime_types.iter().any(|m| {
        let m = m.trim().to_ascii_lowercase();
        if m.is_empty() {
            return false;
        }
        if m == wanted || m == "*" || m == "*/*" {
            return true;
        }
        if let Some(prefix) = m.strip_suffix("/*") {
            return wanted.starts_with(prefix) && wanted.as_bytes().get(prefix.len()) == Some(&b'/');
        }
        false
    })
}

/// Lista os aplicativos instalados; quando `mime` é informado, marca os
/// compatíveis (`matches`) e os coloca no início da lista. Também retorna o
/// aplicativo padrão do sistema para o tipo (via `xdg-mime`/`mimeapps.list`).
pub fn list_for(mime: &str) -> (Vec<DesktopApp>, Option<String>) {
    let mut apps: Vec<DesktopApp> = scan_entries().into_iter().map(|e| e.app).collect();
    if !mime.trim().is_empty() {
        for app in apps.iter_mut() {
            app.matches = mime_matches(app, mime);
        }
    }
    apps.sort_by(|a, b| {
        b.matches
            .cmp(&a.matches)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    let default = if mime.trim().is_empty() {
        None
    } else {
        default_app_for(mime)
    };
    (apps, default)
}

/// Aplicativo padrão do sistema para o MIME informado (id do atalho, ex. `vlc.desktop`).
pub fn default_app_for(mime: &str) -> Option<String> {
    let mime = mime.trim();
    if mime.is_empty() {
        return None;
    }
    if let Some(bin) = util::which("xdg-mime") {
        if let Ok(out) = Command::new(bin)
            .args(["query", "default", mime])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
        {
            if out.status.success() {
                let id = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !id.is_empty() {
                    return Some(id);
                }
            }
        }
    }
    default_from_mimeapps(mime)
}

fn default_from_mimeapps(mime: &str) -> Option<String> {
    let mut files: Vec<PathBuf> = Vec::new();
    if let Some(cfg) = std::env::var_os("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
        files.push(PathBuf::from(cfg).join("mimeapps.list"));
    } else {
        files.push(util::home().join(".config/mimeapps.list"));
    }
    files.push(xdg_data_home().join("applications/mimeapps.list"));
    for d in xdg_data_dirs() {
        files.push(d.join("applications/mimeapps.list"));
    }
    files.push(PathBuf::from("/etc/xdg/mimeapps.list"));
    for file in files {
        let Ok(text) = std::fs::read_to_string(&file) else {
            continue;
        };
        let mut in_default = false;
        for line in text.lines() {
            let line = line.trim();
            if line.starts_with('[') {
                in_default = line == "[Default Applications]";
                continue;
            }
            if !in_default {
                continue;
            }
            if let Some((k, v)) = line.split_once('=') {
                if k.trim() == mime {
                    if let Some(id) = v.split(';').map(str::trim).find(|x| !x.is_empty()) {
                        return Some(id.to_string());
                    }
                }
            }
        }
    }
    None
}

fn find_app(id: &str) -> Option<AppEntry> {
    scan_entries().into_iter().find(|e| e.app.id == id)
}

fn valid_app_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 256
        && !id.contains('/')
        && !id.contains('\\')
        && !id.contains("..")
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '+'))
}

fn valid_mime(mime: &str) -> bool {
    !mime.is_empty()
        && mime.len() <= 128
        && mime.contains('/')
        && mime
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '+' | '-' | '_'))
}

/// Define o aplicativo como padrão do sistema para o tipo MIME (via `xdg-mime`).
pub fn set_default(app_id: &str, mime: &str) -> Result<(), String> {
    let id = app_id.trim();
    let mime = mime.trim();
    if !valid_app_id(id) {
        return Err("aplicativo inválido".into());
    }
    if !valid_mime(mime) {
        return Err("tipo de arquivo inválido".into());
    }
    let bin = util::which("xdg-mime")
        .ok_or_else(|| "xdg-mime não está instalado".to_string())?;
    let out = Command::new(bin)
        .args(["default", id, mime])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .output()
        .map_err(|e| format!("xdg-mime: {e}"))?;
    if out.status.success() {
        Ok(())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() {
            "xdg-mime default falhou".into()
        } else {
            err
        })
    }
}

fn tokenize_exec(exec: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut has = false;
    let mut chars = exec.chars();
    while let Some(c) = chars.next() {
        if let Some(q) = quote {
            if c == '\\' && q == '"' {
                if let Some(next) = chars.next() {
                    cur.push(next);
                }
            } else if c == q {
                quote = None;
            } else {
                cur.push(c);
            }
            has = true;
            continue;
        }
        match c {
            '\'' | '"' => {
                quote = Some(c);
                has = true;
            }
            '\\' => {
                if let Some(next) = chars.next() {
                    cur.push(next);
                    has = true;
                }
            }
            c if c.is_whitespace() => {
                if has {
                    out.push(std::mem::take(&mut cur));
                    has = false;
                }
            }
            _ => {
                cur.push(c);
                has = true;
            }
        }
    }
    if has {
        out.push(cur);
    }
    out
}

fn build_exec_args(exec: &str, paths: &[String]) -> Result<Vec<String>, String> {
    let tokens = tokenize_exec(exec);
    let mut args: Vec<String> = Vec::new();
    let mut used_path = false;
    for tok in tokens {
        match tok.as_str() {
            "%f" | "%u" => {
                if let Some(p) = paths.first() {
                    args.push(p.clone());
                    used_path = true;
                }
                continue;
            }
            "%F" | "%U" => {
                args.extend(paths.iter().cloned());
                used_path = true;
                continue;
            }
            "%i" | "%c" | "%k" | "%d" | "%D" | "%n" | "%N" | "%v" | "%m" => continue,
            _ => {}
        }
        let mut replaced = String::new();
        let mut had_code = false;
        let mut chars = tok.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '%' {
                match chars.peek().copied() {
                    Some('%') => {
                        chars.next();
                        replaced.push('%');
                    }
                    Some('f') | Some('u') => {
                        chars.next();
                        if let Some(p) = paths.first() {
                            replaced.push_str(p);
                        }
                        had_code = true;
                    }
                    Some('F') | Some('U') => {
                        chars.next();
                        if let Some(p) = paths.first() {
                            replaced.push_str(p);
                        }
                        had_code = true;
                    }
                    Some('i') | Some('c') | Some('k') | Some('d') | Some('D') | Some('n')
                    | Some('N') | Some('v') | Some('m') => {
                        chars.next();
                        had_code = true;
                    }
                    _ => replaced.push(c),
                }
            } else {
                replaced.push(c);
            }
        }
        if !replaced.is_empty() {
            args.push(replaced);
        }
        if had_code {
            used_path = true;
        }
    }
    if !used_path {
        args.extend(paths.iter().cloned());
    }
    if args.is_empty() {
        return Err("linha Exec inválida no atalho do aplicativo".into());
    }
    Ok(args)
}

/// Abre `paths` com o aplicativo `app_id`. Usa `gio launch` quando disponível
/// (respeita DBusActivatable, field codes e notificação de início) e recorre à
/// interpretação da linha `Exec` do atalho como alternativa.
pub fn launch_with(app_id: &str, paths: &[String]) -> Result<String, String> {
    let id = app_id.trim();
    if !valid_app_id(id) {
        return Err("aplicativo inválido".into());
    }
    let paths: Vec<String> = paths
        .iter()
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .collect();
    if paths.is_empty() {
        return Err("nenhum arquivo informado".into());
    }
    for p in &paths {
        if !Path::new(p).exists() {
            return Err(format!("arquivo não encontrado: {p}"));
        }
    }
    let entry = find_app(id).ok_or_else(|| format!("aplicativo não encontrado: {id}"))?;

    if let Some(gio) = util::which("gio") {
        let mut cmd = Command::new(gio);
        cmd.arg("launch")
            .arg(&entry.path)
            .args(&paths)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if let Ok(status) = cmd.status() {
            if status.success() {
                return Ok(entry.app.name);
            }
        }
    }

    let args = build_exec_args(&entry.app.exec, &paths)?;
    if args.is_empty() {
        return Err("linha Exec inválida no atalho do aplicativo".into());
    }
    let mut cmd = Command::new(&args[0]);
    cmd.args(&args[1..])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(parent) = Path::new(&paths[0]).parent() {
        if parent.is_dir() {
            cmd.current_dir(parent);
        }
    }
    cmd.spawn().map_err(|e| format!("{}: {e}", args[0]))?;
    Ok(entry.app.name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expands_field_codes() {
        let args = build_exec_args(
            "mpv --player-operation-mode=pseudo-gui -- %U",
            &["/tmp/a.mp3".into(), "/tmp/b.mp3".into()],
        )
        .unwrap();
        assert_eq!(
            args,
            vec![
                "mpv",
                "--player-operation-mode=pseudo-gui",
                "--",
                "/tmp/a.mp3",
                "/tmp/b.mp3"
            ]
        );
    }

    #[test]
    fn tokenizes_quotes_and_appends_missing_field() {
        let args = build_exec_args("\"/opt/My App/app\" --flag", &["/tmp/a b.mp3".into()]).unwrap();
        assert_eq!(args, vec!["/opt/My App/app", "--flag", "/tmp/a b.mp3"]);
    }

    #[test]
    fn wildcard_mime_matches() {
        let app = DesktopApp {
            id: "x.desktop".into(),
            name: "X".into(),
            icon: String::new(),
            comment: String::new(),
            exec: "x %f".into(),
            mime_types: vec!["audio/*".into()],
            categories: vec![],
            matches: false,
        };
        assert!(mime_matches(&app, "audio/mpeg"));
        assert!(!mime_matches(&app, "video/mp4"));
    }
}
