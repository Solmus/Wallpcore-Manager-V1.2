//! Integração com o ambiente GNOME: nomes de pastas XDG, tema/ícone do sistema
//! e resolução de ícones do tema instalado (Adwaita, Yaru, WhiteSur…).
//!
//! Usar os ícones/pastas/tema do GNOME deixa o app mais leve: a interface não
//! precisa embutir nem renderizar um SVG por item, e o cache do tema já usado
//! pelo Shell/GTK é reaproveitado pelo WebKitGTK.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};

use crate::util;

fn gsettings_raw(schema: &str, key: &str) -> Option<String> {
    util::run("gsettings", &["get", schema, key]).ok()
}

fn gsettings_string(schema: &str, key: &str) -> Option<String> {
    let raw = gsettings_raw(schema, key)?;
    let t = raw.trim();
    let value = if t.len() >= 2 && t.starts_with('\'') && t.ends_with('\'') {
        &t[1..t.len() - 1]
    } else if t.len() >= 2 && t.starts_with('"') && t.ends_with('"') {
        &t[1..t.len() - 1]
    } else {
        t
    };
    let value = value.replace("\\'", "'").replace("\\\"", "\"");
    if value.is_empty() || value == "@as []" {
        None
    } else {
        Some(value)
    }
}

fn gtk_settings_ini(key: &str) -> Option<String> {
    let home = util::home();
    for path in [
        home.join(".config/gtk-3.0/settings.ini"),
        home.join(".config/gtk-4.0/settings.ini"),
    ] {
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        for line in text.lines() {
            let line = line.trim();
            let Some((k, v)) = line.split_once('=') else {
                continue;
            };
            if k.trim() == key {
                let value = v.trim().trim_matches('"').trim_matches('\'');
                if !value.is_empty() {
                    return Some(value.to_string());
                }
            }
        }
    }
    None
}

pub fn icon_theme() -> String {
    static CACHE: OnceLock<String> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            if let Some(v) = gsettings_string("org.gnome.desktop.interface", "icon-theme") {
                return v;
            }
            if let Some(v) = gtk_settings_ini("gtk-icon-theme-name") {
                return v;
            }
            "Adwaita".to_string()
        })
        .clone()
}

fn gtk_theme() -> String {
    if let Some(v) = gsettings_string("org.gnome.desktop.interface", "gtk-theme") {
        return v;
    }
    gtk_settings_ini("gtk-theme-name").unwrap_or_default()
}

/// Lê `~/.config/user-dirs.dirs` (pastas localizadas do GNOME, ex.: Imagens,
/// Vídeos, Documentos, Downloads) e devolve os caminhos já expandidos.
pub fn user_dirs() -> HashMap<String, String> {
    let mut out = HashMap::new();
    let home = util::home();
    let path = util::config_dir_home().join("user-dirs.dirs");
    let Ok(text) = std::fs::read_to_string(path) else {
        return out;
    };
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, raw)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        if !key.starts_with("XDG_") || !key.ends_with("_DIR") {
            continue;
        }
        let mut value = raw.trim().trim_matches('"').to_string();
        value = value.replace("\\\"", "\"").replace("\\\\", "\\");
        let home_str = home.to_string_lossy().to_string();
        if let Some(rest) = value.strip_prefix("$HOME") {
            value = format!("{home_str}{rest}");
        } else if let Some(rest) = value.strip_prefix("${HOME}") {
            value = format!("{home_str}{rest}");
        }
        if !value.is_empty() && value.starts_with('/') && Path::new(&value).exists() {
            out.insert(key.to_string(), value);
        }
    }
    out
}

pub fn user_dir(key: &str) -> Option<PathBuf> {
    user_dirs().get(key).map(PathBuf::from)
}

fn extension_enabled(uuid: &str) -> bool {
    let raw = gsettings_raw("org.gnome.shell", "enabled-extensions").unwrap_or_default();
    raw.contains(uuid)
}

/// Ícones freedesktop padrão usados pela interface (com fallback SVG embutido).
const STANDARD_ICONS: &[&str] = &[
    "user-home",
    "user-desktop",
    "folder",
    "folder-open",
    "folder-documents",
    "folder-downloads",
    "folder-pictures",
    "folder-videos",
    "folder-music",
    "folder-remote",
    "user-trash",
    "drive-harddisk",
    "drive-removable-media-usb",
    "drive-removable-media",
    "phone",
    "network-workgroup",
    "text-x-generic",
    "image-x-generic",
    "video-x-generic",
    "audio-x-generic",
    "application-pdf",
    "x-office-document",
    "x-office-spreadsheet",
    "x-office-presentation",
    "text-x-script",
    "application-json",
    "font-x-generic",
    "package-x-generic",
    "application-x-executable",
    "folder-saved-search",
];

fn available_icons(theme: &str, size: u32) -> Value {
    let mut map = serde_json::Map::new();
    for name in STANDARD_ICONS {
        map.insert(
            (*name).to_string(),
            Value::Bool(resolve_icon(theme, name, size).is_some()),
        );
    }
    Value::Object(map)
}

fn unquote_gvariant(raw: &str) -> String {
    let t = raw.trim();
    let value = if t.len() >= 2 && t.starts_with('\'') && t.ends_with('\'') {
        &t[1..t.len() - 1]
    } else if t.len() >= 2 && t.starts_with('"') && t.ends_with('"') {
        &t[1..t.len() - 1]
    } else {
        t
    };
    value.replace("\\'", "'").replace("\\\"", "\"")
}

fn extension_dir(uuid: &str) -> Option<PathBuf> {
    let home = util::home();
    [
        home.join(".local/share/gnome-shell/extensions").join(uuid),
        PathBuf::from("/usr/local/share/gnome-shell/extensions").join(uuid),
        PathBuf::from("/usr/share/gnome-shell/extensions").join(uuid),
    ]
    .into_iter()
    .find(|p| p.is_dir())
}

fn gsettings_ext(schema_dir: &Path, schema: &str, key: &str) -> Option<String> {
    let dir = schema_dir.to_string_lossy().to_string();
    let raw = util::run("gsettings", &["--schemadir", &dir, "get", schema, key]).ok()?;
    let value = unquote_gvariant(&raw);
    if value.is_empty() || value == "@as []" {
        None
    } else {
        Some(value)
    }
}

fn gvariant_number_after(raw: &str, key: &str) -> Option<f64> {
    for pat in [format!("'{key}': <"), format!("\"{key}\": <")] {
        if let Some(i) = raw.find(&pat) {
            let rest = &raw[i + pat.len()..];
            let end = rest
                .find(|c: char| {
                    !(c.is_ascii_digit() || c == '.' || c == '-' || c == '+' || c == 'e' || c == 'E')
                })
                .unwrap_or(rest.len());
            if let Ok(v) = rest[..end].trim().parse::<f64>() {
                return Some(v);
            }
        }
    }
    None
}

/// Lê personalizações visuais das extensões GNOME instaladas (Blur my Shell,
/// Dhruva, opacidade etc.) sem falhar quando alguma delas não está presente.
pub fn extensions_appearance() -> Value {
    let blur_dir = extension_dir("blur-my-shell@aunetx");
    let dhruva_dir = extension_dir("dhruva@narkagni");

    let blur_installed = blur_dir.is_some();
    let blur_enabled = extension_enabled("blur-my-shell@aunetx");
    let mut blur_radius = 30.0_f64;
    let mut blur_brightness = 0.6_f64;
    if let Some(dir) = &blur_dir {
        let sd = dir.join("schemas");
        if let Some(raw) =
            gsettings_ext(&sd, "org.gnome.shell.extensions.blur-my-shell", "pipelines")
        {
            if let Some(v) = gvariant_number_after(&raw, "unscaled_radius") {
                blur_radius = v;
            }
            if let Some(v) = gvariant_number_after(&raw, "brightness") {
                blur_brightness = v;
            }
            if let Some(v) = gvariant_number_after(&raw, "sigma") {
                blur_radius = v;
            }
        }
        if let Some(v) = gsettings_ext(&sd, "org.gnome.shell.extensions.blur-my-shell", "sigma")
            .and_then(|x| x.parse::<f64>().ok())
        {
            blur_radius = v;
        }
        if let Some(v) =
            gsettings_ext(&sd, "org.gnome.shell.extensions.blur-my-shell", "brightness")
                .and_then(|x| x.parse::<f64>().ok())
        {
            blur_brightness = v;
        }
    }
    let blur_json = json!({
        "installed": blur_installed,
        "enabled": blur_enabled,
        "radius": blur_radius,
        "sigma": blur_radius.round() as i64,
        "brightness": blur_brightness,
        "schemaDir": blur_dir.as_ref().map(|d| d.join("schemas").to_string_lossy().to_string()).unwrap_or_default(),
    });

    let dhruva_installed = dhruva_dir.is_some();
    let dhruva_enabled = extension_enabled("dhruva@narkagni");
    let dhruva_schema = "org.gnome.shell.extensions.dhruva";
    let dhruva_val = |key: &str| -> Option<String> {
        let dir = dhruva_dir.as_ref()?;
        gsettings_ext(&dir.join("schemas"), dhruva_schema, key)
    };
    let background_color =
        dhruva_val("background-color").unwrap_or_else(|| "#241F31".to_string());
    let background_opacity = dhruva_val("background-opacity")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(75.0);
    let use_gradient = dhruva_val("use-gradient")
        .map(|v| v == "true")
        .unwrap_or(false);
    let background_gradient_color =
        dhruva_val("background-gradient-color").unwrap_or_else(|| "#333333".to_string());
    let blur_enabled = dhruva_val("blur-enabled")
        .map(|v| v == "true")
        .unwrap_or(false);
    let blur_intensity = dhruva_val("blur-intensity")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(40.0);
    let blur_brightness = dhruva_val("blur-brightness")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(0.25);
    let blur_tint_color =
        dhruva_val("blur-tint-color").unwrap_or_else(|| "#241F31".to_string());
    let blur_tint_opacity = dhruva_val("blur-tint-opacity")
        .and_then(|v| v.parse::<f64>().ok())
        .unwrap_or(0.25);
    let border_radius = dhruva_val("border-radius")
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(18);
    let dock_theme = dhruva_val("dock-theme").unwrap_or_else(|| "default".to_string());
    let indicator_color =
        dhruva_val("indicator-color").unwrap_or_else(|| "#ffffff".to_string());
    let stroke_color = dhruva_val("stroke-color").unwrap_or_else(|| "#ffffff".to_string());

    let dhruva_json = json!({
        "installed": dhruva_installed,
        "enabled": dhruva_enabled,
        "backgroundColor": background_color,
        "backgroundOpacity": background_opacity,
        "backgroundGradientColor": background_gradient_color,
        "useGradient": use_gradient,
        "blurEnabled": blur_enabled,
        "blurIntensity": blur_intensity,
        "blurBrightness": blur_brightness,
        "blurTintColor": blur_tint_color,
        "blurTintOpacity": blur_tint_opacity,
        "borderRadius": border_radius,
        "dockTheme": dock_theme,
        "indicatorColor": indicator_color,
        "strokeColor": stroke_color,
        "schemaDir": dhruva_dir.as_ref().map(|d| d.join("schemas").to_string_lossy().to_string()).unwrap_or_default(),
    });

    let opacity = if dhruva_enabled {
        (background_opacity / 100.0).clamp(0.35, 1.0)
    } else {
        f64::NAN
    };
    let mut out = json!({
        "blurMyShell": blur_json,
        "dhruva": dhruva_json,
    });
    if opacity.is_finite() {
        out["opacity"] = json!(opacity);
    }
    out
}

/// Informações do GNOME expostas à interface (tema, cor de destaque, pastas).
pub fn detect() -> Value {
    let icon_theme = icon_theme();
    let icons = available_icons(&icon_theme, 48);
    let gtk_theme = gtk_theme();
    let color_scheme =
        gsettings_string("org.gnome.desktop.interface", "color-scheme").unwrap_or_default();
    let accent = gsettings_string("org.gnome.desktop.interface", "accent-color").unwrap_or_default();
    let font_name = gsettings_string("org.gnome.desktop.interface", "font-name").unwrap_or_default();
    let dark = if color_scheme.contains("dark") {
        true
    } else if color_scheme.contains("light") {
        false
    } else {
        gtk_theme.to_lowercase().contains("dark")
    };
    let dirs = user_dirs();
    let home = util::home();
    let default_dir = |key: &str, sub: &str| -> String {
        dirs.get(key)
            .cloned()
            .unwrap_or_else(|| home.join(sub).to_string_lossy().to_string())
    };
    let user_dirs_json = json!({
        "desktop": default_dir("XDG_DESKTOP_DIR", "Desktop"),
        "documents": default_dir("XDG_DOCUMENTS_DIR", "Documents"),
        "downloads": default_dir("XDG_DOWNLOAD_DIR", "Downloads"),
        "pictures": default_dir("XDG_PICTURES_DIR", "Pictures"),
        "videos": default_dir("XDG_VIDEOS_DIR", "Videos"),
        "music": default_dir("XDG_MUSIC_DIR", "Music"),
        "templates": default_dir("XDG_TEMPLATES_DIR", "Templates"),
        "publicshare": default_dir("XDG_PUBLICSHARE_DIR", "Public"),
    });
    let blur_my_shell = extension_enabled("blur-my-shell@aunetx");
    // Lista pequena só das extensões úteis para o app (sem varrer o sistema).
    let wpcore_ext = extension_enabled(crate::wallpaper::EXT_UUID);
    json!({
        "iconTheme": icon_theme,
        "gtkTheme": gtk_theme,
        "colorScheme": color_scheme,
        "dark": dark,
        "accent": accent,
        "fontName": font_name,
        "userDirs": user_dirs_json,
        "icons": icons,
        "blurMyShell": blur_my_shell,
        "wpcoreExtension": wpcore_ext,
        "extensions": extensions_appearance(),
    })
}

// ---------------------------------------------------------------------------
// Resolução de ícones do tema instalado (usada pela rota /theme-icon)
// ---------------------------------------------------------------------------

fn icon_cache() -> &'static Mutex<HashMap<String, Option<PathBuf>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Option<PathBuf>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn icon_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let home = util::home();
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        if !xdg.is_empty() {
            roots.push(PathBuf::from(xdg).join("icons"));
        }
    }
    roots.push(home.join(".local/share/icons"));
    roots.push(home.join(".icons"));
    let mut data_dirs: Vec<String> = std::env::var("XDG_DATA_DIRS")
        .unwrap_or_else(|_| "/usr/local/share:/usr/share".into())
        .split(':')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect();
    if data_dirs.is_empty() {
        data_dirs = vec!["/usr/local/share".into(), "/usr/share".into()];
    }
    for dir in data_dirs {
        roots.push(PathBuf::from(dir).join("icons"));
    }
    roots.push(PathBuf::from("/usr/share/icons"));
    let mut seen = HashSet::new();
    roots.retain(|p| seen.insert(p.clone()));
    roots
}

fn find_theme_dir(theme: &str) -> Option<PathBuf> {
    for root in icon_roots() {
        let candidate = root.join(theme);
        if candidate.join("index.theme").is_file() || candidate.is_dir() {
            return Some(candidate);
        }
    }
    None
}

#[derive(Clone)]
struct ThemeSection {
    size: u32,
    kind: String,
}

struct ThemeInfo {
    dirs: Vec<String>,
    sections: HashMap<String, ThemeSection>,
    inherits: Vec<String>,
}

fn parse_theme_info(theme_dir: &Path) -> Option<ThemeInfo> {
    let text = std::fs::read_to_string(theme_dir.join("index.theme")).ok()?;
    let mut current = String::new();
    let mut raw: HashMap<String, HashMap<String, String>> = HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            current = line[1..line.len() - 1].trim().to_string();
            raw.entry(current.clone()).or_default();
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            raw.entry(current.clone())
                .or_default()
                .insert(k.trim().to_string(), v.trim().to_string());
        }
    }
    let main = raw.get("Icon Theme")?;
    let mut dirs: Vec<String> = Vec::new();
    for key in ["Directories", "ScaledDirectories"] {
        if let Some(value) = main.get(key) {
            for d in value.split(',') {
                let d = d.trim();
                if !d.is_empty() && !dirs.iter().any(|x| x == d) {
                    dirs.push(d.to_string());
                }
            }
        }
    }
    let inherits = main
        .get("Inherits")
        .map(|s| {
            s.split(',')
                .map(|x| x.trim().to_string())
                .filter(|x| !x.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let mut sections = HashMap::new();
    for (name, values) in &raw {
        if name == "Icon Theme" {
            continue;
        }
        let size = values
            .get("Size")
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(48);
        let kind = values.get("Type").cloned().unwrap_or_else(|| "Fixed".into());
        sections.insert(name.clone(), ThemeSection { size, kind });
    }
    Some(ThemeInfo { dirs, sections, inherits })
}

fn candidate_names(name: &str) -> Vec<String> {
    let mut names = vec![
        format!("{name}.svg"),
        format!("{name}.png"),
        format!("{name}-symbolic.svg"),
        format!("{name}-symbolic.png"),
    ];
    if let Some(base) = name.strip_suffix("-symbolic") {
        names.push(format!("{base}.svg"));
        names.push(format!("{base}.png"));
    }
    names
}

fn lookup_in_theme(theme_dir: &Path, name: &str, size: u32, info: Option<&ThemeInfo>) -> Option<PathBuf> {
    let names = candidate_names(name);
    if let Some(tree) = info {
        let mut dirs: Vec<(u32, String, bool)> = tree
            .dirs
            .iter()
            .map(|d| {
                let sec = tree.sections.get(d);
                let dsize = sec.map(|s| s.size).unwrap_or(48);
                let kind = sec.map(|s| s.kind.as_str()).unwrap_or("Fixed");
                let symbolic = kind.eq_ignore_ascii_case("Symbolic")
                    || d.to_lowercase().contains("symbolic");
                let lower = d.to_lowercase();
                // Diretório vetorial "scalable" é preferido depois de um tamanho exato;
                // diretórios "Scalable" com tamanho fixo (ex.: Yaru 256x256) pontuam pela
                // distância ao tamanho pedido, para não devolver um PNG grande demais.
                let base = if symbolic {
                    5000 + dsize.abs_diff(size)
                } else if kind.eq_ignore_ascii_case("Scalable") {
                    if lower == "scalable" || lower.starts_with("scalable/") {
                        1
                    } else {
                        dsize.abs_diff(size) * 2
                    }
                } else {
                    dsize.abs_diff(size) * 2
                };
                (base, d.clone(), symbolic)
            })
            .collect();
        dirs.sort_by_key(|(score, _, _)| *score);
        for (_, dir, _) in dirs {
            let base = theme_dir.join(&dir);
            for n in &names {
                let candidate = base.join(n);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
        return None;
    }
    // Tema sem index.theme: procura nos diretórios padrão do freedesktop.
    let size_dirs = [
        format!("{size}x{size}"),
        "64x64".into(),
        "48x48".into(),
        "32x32".into(),
        "24x24".into(),
        "16x16".into(),
        "128x128".into(),
        "256x256".into(),
        "scalable".into(),
        "symbolic".into(),
    ];
    let contexts = ["places", "apps", "mimes", "mimetypes", "devices", "categories", "actions", "status", "emblems"];
    for sd in &size_dirs {
        for ctx in contexts {
            for n in &names {
                let candidate = theme_dir.join(sd).join(ctx).join(n);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn safe_icon_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 96
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '+'))
}

/// Localiza um ícone no tema do GNOME (respeitando herança do index.theme).
pub fn find_icon(name: &str, size: u32) -> Option<PathBuf> {
    let name = name.trim();
    if !safe_icon_name(name) {
        return None;
    }
    let size = size.clamp(8, 512);
    let theme = icon_theme();
    let key = format!("{theme}|{name}|{size}");
    if let Some(hit) = icon_cache().lock().unwrap().get(&key).cloned() {
        return hit;
    }
    let resolved = resolve_icon(&theme, name, size);
    icon_cache()
        .lock()
        .unwrap()
        .insert(key, resolved.clone());
    resolved
}

fn resolve_icon(theme: &str, name: &str, size: u32) -> Option<PathBuf> {
    let mut chain: Vec<String> = Vec::new();
    let push = |t: String, chain: &mut Vec<String>| {
        if !t.is_empty() && !chain.iter().any(|x| x == &t) {
            chain.push(t);
        }
    };
    push(theme.to_string(), &mut chain);
    let mut idx = 0usize;
    while idx < chain.len() && chain.len() < 12 {
        let current = chain[idx].clone();
        idx += 1;
        if let Some(dir) = find_theme_dir(&current) {
            if let Some(info) = parse_theme_info(&dir) {
                for parent in &info.inherits {
                    push(parent.clone(), &mut chain);
                }
            }
        }
    }
    // Fallbacks sempre presentes em sistemas GNOME.
    push("hicolor".into(), &mut chain);
    if theme != "Adwaita" {
        push("Adwaita".into(), &mut chain);
    }
    for t in chain {
        let Some(dir) = find_theme_dir(&t) else {
            continue;
        };
        let info = parse_theme_info(&dir);
        if let Some(path) = lookup_in_theme(&dir, name, size, info.as_ref()) {
            return Some(path);
        }
    }
    None
}
