//! Wallpcore Manager V1.4 — motor (engine) em Rust.
//!
//! Este crate concentra toda a lógica de domínio do aplicativo, sem depender de
//! GTK/Tauri. A camada de interface (`wpcore-manager`) apenas expõe estas
//! funções por um bridge HTTP local (127.0.0.1) para a WebView.

pub mod apps;
pub mod archive;
pub mod cloud;
pub mod convert;
pub mod files;
pub mod gnome;
pub mod media;
pub mod monitors;
pub mod net;
pub mod openwith;
pub mod settings;
pub mod storage;
pub mod trash;
pub mod update;
pub mod util;
pub mod wallpaper;

pub const APP_NAME: &str = "Wallpcore Manager V1.4";
pub const APP_VERSION: &str = "1.4.0";
pub const APP_ID: &str = "com.wallpcore.manager";

/// Lista de recursos opcionais detectados no sistema. A interface usa isso
/// para habilitar/desabilitar botões e explicar o que falta.
pub fn capabilities() -> serde_json::Value {
    use serde_json::json;
    let has = |bin: &str| util::which(bin).is_some();
    json!({
        "mpv": has("mpv"),
        "ffmpeg": has("ffmpeg"),
        "ffprobe": has("ffprobe"),
        "gsettings": has("gsettings"),
        "gdbus": has("gdbus"),
        "gnomeExtensions": has("gnome-extensions"),
        "zip": has("zip"),
        "unzip": has("unzip"),
        "sevenZip": has("7z") || has("7za"),
        "rar": has("rar") || has("unrar"),
        "tar": has("tar"),
        "pkexec": has("pkexec"),
        "xdgOpen": has("xdg-open"),
        "xdgEmail": has("xdg-email"),
        "bluetoothSendto": has("bluetooth-sendto"),
        "nvidiaSmi": has("nvidia-smi"),
        "vainfo": has("vainfo"),
        "lsblk": has("lsblk"),
    })
}
