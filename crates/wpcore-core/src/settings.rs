//! Preferências persistentes, modelos (templates) e atalhos personalizáveis.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::util;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Slideshow {
    pub enabled: bool,
    pub mode: String,
    pub shuffle: bool,
    pub interval: u32,
}

impl Default for Slideshow {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: "all".into(),
            shuffle: true,
            interval: 60,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Shortcut {
    pub id: String,
    pub label: String,
    pub keys: String,
    pub action: String,
}

impl Default for Shortcut {
    fn default() -> Self {
        Self {
            id: String::new(),
            label: String::new(),
            keys: String::new(),
            action: String::new(),
        }
    }
}

/// Item do painel esquerdo (rede local, nuvem ou atalho personalizado).
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct SideItem {
    pub id: String,
    pub label: String,
    pub icon: String,
    pub kind: String, // network | cloud | folder | trash
    pub target: String,
    pub protocol: String, // ftp | smb | webdav | device | custom
    pub detail: String,
    pub visible: bool,
    pub order: i64,
}

impl Default for SideItem {
    fn default() -> Self {
        Self {
            id: String::new(),
            label: String::new(),
            icon: "folder".into(),
            kind: "folder".into(),
            target: String::new(),
            protocol: String::new(),
            detail: String::new(),
            visible: true,
            order: 0,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct PeerSettings {
    /// Nome exibido na descoberta da rede.
    pub name: String,
    /// Senha exigida para parear (vazia = aberto, apenas leitura).
    pub password: String,
    /// Permitir que pares escrevam (upload/delete/rename).
    pub allow_write: bool,
    /// Porta fixa do servidor de pares (0 = a mesma do app).
    pub port: u16,
    /// Descoberta automática por UDP.
    pub discover: bool,
    /// Pares já pareados (id do peer).
    pub paired: Vec<String>,
}

impl Default for PeerSettings {
    fn default() -> Self {
        let host = std::fs::read_to_string("/etc/hostname")
            .map(|s| s.trim().to_string())
            .unwrap_or_else(|_| "Wallpcore".into());
        Self {
            name: host,
            password: String::new(),
            allow_write: false,
            port: 0,
            discover: true,
            paired: Vec::new(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub theme: String,
    pub accent: String, // red | blue | green | purple | orange
    pub view_mode: String, // grid | list
    pub ui_scale: f64,
    pub display_mode: String, // both | icons | text
    pub icons_filled: bool,
    /// Cor personalizada dos ícones/botões (hex/rgb); vazio = acompanha a paleta.
    pub icon_color: String,
    /// Cor personalizada de fundo da interface (hex/rgb); vazio = padrão do tema.
    pub bg_color: String,

    /// Janela translúcida com fundo do desktop visível e blur opcional (extensão GNOME).
    pub window_transparent: bool,
    pub window_opacity: f64,
    pub window_blur: bool,
    pub window_blur_radius: u32,
    /// Usa os ícones do tema do GNOME (via /theme-icon) com fallback nos SVGs embutidos.
    pub system_icons: bool,

    pub show_left: bool,
    pub show_right: bool,
    pub show_menubar: bool,
    pub left_collapsed: bool,
    pub right_collapsed: bool,
    pub left_width: f64,
    pub right_width: f64,

    pub show_thumbnails: bool,
    pub show_names: bool,
    pub show_extensions: bool,
    pub show_details: bool,
    pub show_directory: bool,
    pub show_archive: bool,
    /// Extensões (sem ponto, em minúsculas) ocultas na explorer pelo diálogo Exibir > Extensões.
    pub hidden_extensions: Vec<String>,
    pub grid_size: u32,

    pub sort_by: String, // name | type | date | resolution | size
    pub sort_dir: String, // asc | desc
    pub category: String, // images | videos | audio | documents | apps
    /// Nas abas de categoria, separa os arquivos por pasta adicionada (Exibir > Mostrar por pastas).
    pub category_group_by_folder: bool,

    pub hwdec: String, // auto-safe | vaapi | nvdec | no
    pub renderer: String, // gpu | cpu
    pub battery_limit: u32,
    pub pause_on_battery: bool,
    pub pause_fullscreen: bool,
    pub pause_maximized: bool,

    pub volume: u32,
    pub muted: bool,
    pub speed: f64,
    pub wallpaper_scale: String, // fill | fit | stretch | center | tile
    pub monitors: Vec<i64>,
    pub apply_mode: String, // workspace | monitor | all

    pub slideshow: Slideshow,
    pub folders: Vec<String>,
    pub last_dir: String,
    pub favorites: Vec<String>,
    pub left_items: Vec<SideItem>,
    pub icon_overrides: std::collections::HashMap<String, String>,
    pub label_overrides: std::collections::HashMap<String, String>,
    /// Aplicativo escolhido em "Abrir com..." por tipo MIME (ex.: `audio/mpeg` -> `vlc.desktop`).
    pub open_with: std::collections::HashMap<String, String>,
    pub shortcuts: Vec<Shortcut>,
    pub peer: PeerSettings,
    pub peer_root: String,
    pub convert_audio: String,
    pub convert_video: String,
    pub convert_quality: u32,
    pub convert_bitrate: u32,
    pub convert_mode: String, // vbr | cbr
    pub convert_resolution: String,

    /// Atualizações automáticas: intervalo em dias (1, 7 ou 30). O intervalo
    /// controla sozinho a verificação periódica; não há um botão separado de
    /// "atualizar automaticamente".
    pub update_interval_days: u32,
    /// Pausa temporária das verificações automáticas.
    pub update_paused: bool,
    /// Desativa as verificações automáticas ("Não atualizar").
    pub update_disabled: bool,
    /// Última verificação bem-sucedida (epoch em segundos).
    pub update_last_check: u64,
}

impl Default for Settings {
    fn default() -> Self {
        let home = util::home();
        Self {
            theme: "light".into(),
            accent: "red".into(),
            view_mode: "grid".into(),
            ui_scale: 1.0,
            display_mode: "both".into(),
            icons_filled: false,
            icon_color: String::new(),
            bg_color: String::new(),
            window_transparent: false,
            window_opacity: 0.86,
            window_blur: true,
            window_blur_radius: 32,
            system_icons: false,
            show_left: true,
            show_right: true,
            show_menubar: true,
            left_collapsed: false,
            right_collapsed: false,
            left_width: 16.5,
            right_width: 21.0,
            show_thumbnails: true,
            show_names: true,
            show_extensions: true,
            show_details: false,
            show_directory: false,
            show_archive: true,
            hidden_extensions: Vec::new(),
            grid_size: 100,
            sort_by: "name".into(),
            sort_dir: "asc".into(),
            category: "images".into(),
            category_group_by_folder: false,
            hwdec: "auto-safe".into(),
            renderer: "gpu".into(),
            battery_limit: 20,
            pause_on_battery: true,
            pause_fullscreen: true,
            pause_maximized: false,
            volume: 100,
            muted: true,
            speed: 1.0,
            wallpaper_scale: "fill".into(),
            monitors: Vec::new(),
            apply_mode: "all".into(),
            slideshow: Slideshow::default(),
            folders: default_folders(&home),
            last_dir: home.to_string_lossy().to_string(),
            favorites: Vec::new(),
            left_items: Vec::new(),
            icon_overrides: Default::default(),
            label_overrides: Default::default(),
            open_with: Default::default(),
            shortcuts: default_shortcuts(),
            peer: PeerSettings::default(),
            peer_root: home.to_string_lossy().to_string(),
            convert_audio: "mp3".into(),
            convert_video: "mp4".into(),
            convert_quality: 23,
            convert_bitrate: 6000,
            convert_mode: "vbr".into(),
            convert_resolution: "original".into(),
            update_interval_days: 1,
            update_paused: false,
            update_disabled: false,
            update_last_check: 0,
        }
    }
}

fn default_folders(home: &std::path::Path) -> Vec<String> {
    let mut folders: Vec<String> = Vec::new();
    let mut add = |path: std::path::PathBuf| {
        let s = path.to_string_lossy().to_string();
        if !s.is_empty() && !folders.contains(&s) {
            folders.push(s);
        }
    };
    // Usa as pastas localizadas do GNOME (user-dirs.dirs) primeiro.
    for key in ["XDG_PICTURES_DIR", "XDG_VIDEOS_DIR"] {
        if let Some(path) = crate::gnome::user_dir(key) {
            add(path);
        }
    }
    for sub in ["Imagens", "Pictures", "Vídeos", "Videos"] {
        let candidate = home.join(sub);
        if candidate.is_dir() {
            add(candidate);
        }
    }
    folders
}

fn default_shortcuts() -> Vec<Shortcut> {
    vec![
        Shortcut { id: "left".into(), label: "Mostrar/ocultar painel esquerdo".into(), keys: "Alt+F".into(), action: "toggle-left".into() },
        Shortcut { id: "right".into(), label: "Mostrar/ocultar painel direito".into(), keys: "Alt+Y".into(), action: "toggle-right".into() },
        Shortcut { id: "menu".into(), label: "Mostrar/ocultar menu superior".into(), keys: "Alt+M".into(), action: "toggle-menu".into() },
        Shortcut { id: "fullscreen".into(), label: "Tela cheia".into(), keys: "F11".into(), action: "fullscreen".into() },
        Shortcut { id: "search".into(), label: "Pesquisar arquivos".into(), keys: "Ctrl+F".into(), action: "focus-search".into() },
        Shortcut { id: "refresh".into(), label: "Atualizar pasta".into(), keys: "F5".into(), action: "refresh".into() },
        Shortcut { id: "trash".into(), label: "Mover para a lixeira".into(), keys: "Delete".into(), action: "trash".into() },
        Shortcut { id: "delete".into(), label: "Excluir permanentemente".into(), keys: "Shift+Delete".into(), action: "delete-permanent".into() },
        Shortcut { id: "copy".into(), label: "Copiar".into(), keys: "Ctrl+C".into(), action: "copy".into() },
        Shortcut { id: "cut".into(), label: "Recortar".into(), keys: "Ctrl+X".into(), action: "cut".into() },
        Shortcut { id: "paste".into(), label: "Colar".into(), keys: "Ctrl+V".into(), action: "paste".into() },
        Shortcut { id: "duplicate".into(), label: "Duplicar".into(), keys: "Ctrl+D".into(), action: "duplicate".into() },
        Shortcut { id: "apply".into(), label: "Aplicar wallpaper".into(), keys: "Enter".into(), action: "apply".into() },
        Shortcut { id: "shortcuts".into(), label: "Janela de atalhos".into(), keys: "Ctrl+Shift+K".into(), action: "shortcuts-window".into() },
    ]
}

pub fn settings_path() -> PathBuf {
    util::config_dir().join("settings.json")
}

pub fn load() -> Settings {
    let mut settings = std::fs::read_to_string(settings_path())
        .ok()
        .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
        .unwrap_or_default();
    if settings.folders.is_empty() {
        settings.folders = Settings::default().folders;
    }
    if settings.shortcuts.is_empty() {
        settings.shortcuts = default_shortcuts();
    }
    if !matches!(settings.update_interval_days, 1 | 7 | 30) {
        settings.update_interval_days = 1;
    }
    settings
}

pub fn save(settings: &Settings) -> Result<(), String> {
    util::ensure_dir(&util::config_dir()).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    let tmp = settings_path().with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, settings_path()).map_err(|e| e.to_string())?;
    Ok(())
}

/// Exporta um modelo (template) com metadados.
pub fn export_template(settings: &Settings) -> serde_json::Value {
    serde_json::json!({
        "meta": {
            "app": crate::APP_NAME,
            "version": crate::APP_VERSION,
            "kind": "wallpcore-template",
            "exportedAt": util::now_iso(),
        },
        "settings": settings,
    })
}

pub fn import_template(text: &str) -> Result<Settings, String> {
    let value: serde_json::Value = serde_json::from_str(text).map_err(|e| format!("JSON inválido: {e}"))?;
    let kind = value
        .get("meta")
        .and_then(|m| m.get("kind"))
        .and_then(|k| k.as_str())
        .unwrap_or("");
    if kind != "wallpcore-template" {
        return Err("este arquivo não é um template do Wallpcore Manager".into());
    }
    let settings = value
        .get("settings")
        .ok_or("template sem a seção settings")?
        .clone();
    serde_json::from_value::<Settings>(settings).map_err(|e| format!("template incompatível: {e}"))
}

/// Aplica um patch parcial de preferências (usado pela UI).
pub fn apply_patch(settings: &mut Settings, patch: &serde_json::Value) -> Result<(), String> {
    let mut current = serde_json::to_value(&*settings).map_err(|e| e.to_string())?;
    merge(&mut current, patch);
    *settings = serde_json::from_value(current).map_err(|e| format!("valor inválido: {e}"))?;
    Ok(())
}

fn merge(base: &mut serde_json::Value, patch: &serde_json::Value) {
    match (base, patch) {
        (serde_json::Value::Object(base_map), serde_json::Value::Object(patch_map)) => {
            for (key, value) in patch_map {
                merge(base_map.entry(key.clone()).or_insert(serde_json::Value::Null), value);
            }
        }
        (base_slot, value) => {
            *base_slot = value.clone();
        }
    }
}
