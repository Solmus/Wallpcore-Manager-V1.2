//! Motor de wallpaper: gsettings (imagens) + extensão GNOME via D-Bus (vídeo),
//! com áudio/velocidade aplicados no mpv em execução via IPC Unix.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::{json, Value};

use crate::util;

pub const EXT_UUID: &str = "wpcore-video@wpcore";
pub const EXT_VERSION: u64 = 9;
const DBUS_DEST: &str = "org.gnome.Wpcore.Wallpaper";
const DBUS_PATH: &str = "/org/gnome/Wpcore/Wallpaper";

fn support_dir() -> PathBuf {
    util::home().join(".local/share/wpcore/video-support")
}

fn ext_dir() -> PathBuf {
    util::home()
        .join(".local/share/gnome-shell/extensions")
        .join(EXT_UUID)
}

fn gv_str(value: &str) -> String {
    format!("'{}'", value.replace('\\', "\\\\").replace('\'', "\\'"))
}

pub fn picture_option(scale: &str) -> &'static str {
    match scale {
        "fit" => "scaled",
        "stretch" => "stretched",
        "center" => "centered",
        "tile" => "wallpaper",
        _ => "zoom",
    }
}

pub fn call_method(method: &str, args: &[String]) -> Result<String, String> {
    let mut cmd = Command::new("gdbus");
    cmd.args([
        "call",
        "--session",
        "--dest",
        DBUS_DEST,
        "--object-path",
        DBUS_PATH,
        "--method",
        &format!("{DBUS_DEST}.{method}"),
    ]);
    for arg in args {
        cmd.arg(arg);
    }
    let out = cmd.output().map_err(|e| format!("gdbus: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn dbus_active() -> bool {
    Command::new("gdbus")
        .args([
            "call",
            "--session",
            "--dest",
            DBUS_DEST,
            "--object-path",
            DBUS_PATH,
            "--method",
            "org.freedesktop.DBus.Peer.Ping",
        ])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Extrai a string de uma resposta do gdbus no formato `('texto',)`.
fn parse_gdbus_string(out: &str) -> Option<String> {
    let t = out.trim();
    let inner = t
        .strip_prefix('(')
        .and_then(|s| s.strip_suffix(')'))
        .unwrap_or(t)
        .trim();
    let inner = inner.strip_suffix(',').unwrap_or(inner).trim();
    if !inner.starts_with('\'') {
        return None;
    }
    let mut result = String::new();
    let mut escaped = false;
    for ch in inner[1..].chars() {
        if escaped {
            result.push(ch);
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == '\'' {
            break;
        } else {
            result.push(ch);
        }
    }
    Some(result)
}

fn extension_status_value() -> Option<Value> {
    let raw = call_method("GetStatus", &[]).ok()?;
    let inner = parse_gdbus_string(&raw)?;
    serde_json::from_str(&inner).ok()
}

fn running_extension_version() -> Option<u64> {
    extension_status_value().map(|v| v.get("version").and_then(|x| x.as_u64()).unwrap_or(0))
}

pub fn status() -> Value {
    let installed = ext_dir().join("extension.js").exists();
    let enabled = util::run("gsettings", &["get", "org.gnome.shell", "enabled-extensions"])
        .map(|s| s.contains(EXT_UUID))
        .unwrap_or(false);
    let status_val = extension_status_value();
    let active = dbus_active() || status_val.is_some();
    let running_version = status_val
        .as_ref()
        .map(|v| v.get("version").and_then(|x| x.as_u64()).unwrap_or(0))
        .unwrap_or(0);
    let state = status_val
        .map(|v| v.to_string())
        .unwrap_or_default();
    json!({
        "installed": installed,
        "enabled": enabled,
        "active": active,
        "state": state,
        "extensionVersion": EXT_VERSION,
        "runningVersion": running_version,
        "outdated": active && running_version < EXT_VERSION,
        "extensionDir": ext_dir().to_string_lossy(),
    })
}

fn copy_if_changed(src: &str, dst: &Path) -> bool {
    if let Ok(existing) = std::fs::read_to_string(dst) {
        if existing == src {
            return false;
        }
    }
    let _ = util::ensure_dir(dst.parent().unwrap_or_else(|| Path::new("/")));
    std::fs::write(dst, src).is_ok()
}

fn gsettings_shell(key: &str) -> Option<String> {
    util::run("gsettings", &["get", "org.gnome.shell", key]).ok()
}

fn gsettings_shell_set(key: &str, value: &str) {
    let _ = util::run("gsettings", &["set", "org.gnome.shell", key, value]);
}

/// Interpreta o formato GVariant de string array: "['a', 'b']" ou "@as []".
fn parse_strv(raw: &str) -> Vec<String> {
    let mut s = raw.trim();
    if let Some(rest) = s.strip_prefix('@') {
        s = rest.trim();
        if let Some(rest) = s.strip_prefix("as") {
            s = rest.trim();
        }
    }
    let inner = s
        .strip_prefix('[')
        .and_then(|x| x.strip_suffix(']'))
        .unwrap_or(s);
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut escaped = false;
    for ch in inner.chars() {
        if escaped {
            cur.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => cur.push(ch),
            None if ch == '\'' || ch == '"' => quote = Some(ch),
            None if ch == ',' => {
                let t = cur.trim().to_string();
                if !t.is_empty() {
                    out.push(t);
                }
                cur.clear();
            }
            None => cur.push(ch),
        }
    }
    let t = cur.trim().to_string();
    if !t.is_empty() {
        out.push(t);
    }
    out
}

fn format_strv(items: &[String]) -> String {
    let body = items
        .iter()
        .map(|s| gv_str(s))
        .collect::<Vec<_>>()
        .join(", ");
    format!("[{body}]")
}

/// Ativa a extensão de vídeo de forma robusta, inclusive no primeiro uso/boot
/// (sem sessão gráfica ativa): usa `gnome-extensions enable` e, se necessário,
/// grava direto em `org.gnome.shell enabled-extensions` via gsettings.
fn enable_extension() -> (bool, bool, &'static str) {
    let enabled_list = parse_strv(&gsettings_shell("enabled-extensions").unwrap_or_default());
    let disabled_list = parse_strv(&gsettings_shell("disabled-extensions").unwrap_or_default());
    let was_enabled = enabled_list.iter().any(|e| e == EXT_UUID)
        && !disabled_list.iter().any(|e| e == EXT_UUID);

    // 1) CLI oficial: com a sessão GNOME ativa já carrega a extensão na hora.
    let cli = util::run("gnome-extensions", &["enable", EXT_UUID]);
    let cli_ok = cli.is_ok();

    // 2) Garante o estado em gsettings (funciona mesmo sem sessão/boot inicial).
    let mut enabled = parse_strv(&gsettings_shell("enabled-extensions").unwrap_or_default());
    let mut disabled = parse_strv(&gsettings_shell("disabled-extensions").unwrap_or_default());
    if disabled.iter().any(|e| e == EXT_UUID) {
        disabled.retain(|e| e != EXT_UUID);
        gsettings_shell_set("disabled-extensions", &format_strv(&disabled));
    }
    if !enabled.iter().any(|e| e == EXT_UUID) {
        // Extensões de usuário desativadas globalmente impedem a ativação.
        if gsettings_shell("disable-user-extensions")
            .map(|v| v.trim() == "true")
            .unwrap_or(false)
        {
            gsettings_shell_set("disable-user-extensions", "false");
        }
        enabled.push(EXT_UUID.to_string());
        gsettings_shell_set("enabled-extensions", &format_strv(&enabled));
    }
    let final_enabled = parse_strv(&gsettings_shell("enabled-extensions").unwrap_or_default())
        .iter()
        .any(|e| e == EXT_UUID);
    let via = if final_enabled && cli_ok {
        "gnome-extensions"
    } else if final_enabled {
        "gsettings"
    } else {
        "none"
    };
    (was_enabled, final_enabled, via)
}

/// Instala/atualiza a extensão GNOME que desenha o vídeo na camada de fundo.
/// No primeiro uso (primeiro boot do app) instala e ativa automaticamente a
/// extensão; nas execuções seguintes mantém o estado e reativa se necessário.
pub fn install_video_support(metadata_json: &str, extension_js: &str) -> Value {
    let ext = ext_dir();
    let data = support_dir();
    let manifest_path = data.join("support-manifest.json");
    let prev_manifest: Option<Value> = std::fs::read_to_string(&manifest_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok());
    let had_extension = ext.join("extension.js").exists() && ext.join("metadata.json").exists();
    let first_run = !had_extension || prev_manifest.is_none();
    let _ = util::ensure_dir(&ext);
    let _ = util::ensure_dir(&data);
    let changed_meta = copy_if_changed(metadata_json, &ext.join("metadata.json"));
    let changed_ext = copy_if_changed(extension_js, &ext.join("extension.js"));
    let changed = changed_meta || changed_ext;

    let (was_enabled, enabled, enabled_via) = enable_extension();
    let status_val = extension_status_value();
    let active = status_val.is_some() || dbus_active();
    let running_version = status_val
        .as_ref()
        .map(|v| v.get("version").and_then(|x| x.as_u64()).unwrap_or(0))
        .unwrap_or(0);
    let version_mismatch = active && running_version < EXT_VERSION;
    let requires_restart = if !enabled {
        true
    } else if version_mismatch {
        true
    } else if changed && !first_run && was_enabled && active {
        // Código novo em disco, mas a sessão ainda roda a versão antiga carregada.
        true
    } else {
        !active
    };

    let now = util::now_iso();
    let first_run_at = prev_manifest
        .as_ref()
        .and_then(|m| m.get("firstRunAt").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .unwrap_or_else(|| now.clone());
    let manifest = json!({
        "installedAt": now,
        "firstRunAt": first_run_at,
        "extensionUuid": EXT_UUID,
        "extensionDir": ext.to_string_lossy(),
        "updatedFiles": changed,
        "enabled": enabled,
        "enabledVia": enabled_via,
        "active": active,
        "firstRun": first_run,
        "extensionVersion": EXT_VERSION,
        "runningVersion": running_version,
        "versionMismatch": version_mismatch,
    });
    let _ = std::fs::write(
        &manifest_path,
        serde_json::to_string_pretty(&manifest).unwrap_or_default(),
    );
    let message = if !enabled {
        "Extensão de vídeo instalada, mas não foi possível ativá-la automaticamente. Ative 'Wallpcore Video Background' em Extensões do GNOME.".to_string()
    } else if version_mismatch {
        format!(
            "Extensão de vídeo atualizada para a v{EXT_VERSION}. Reinicie a sessão (logout/login) para carregar a nova versão."
        )
    } else if first_run && requires_restart {
        "Extensão de vídeo instalada e ativada no primeiro uso. Entre na sessão (logout/login) para o vídeo aparecer no plano de fundo.".to_string()
    } else if first_run {
        "Extensão de vídeo instalada e ativada automaticamente no primeiro uso.".to_string()
    } else if changed && requires_restart {
        "Extensão atualizada e ativada. Reinicie a sessão (logout/login) para carregar o novo código.".to_string()
    } else if changed {
        "Extensão atualizada e ativada.".to_string()
    } else if !was_enabled {
        "Extensão de vídeo ativada.".to_string()
    } else if !active {
        "Suporte a vídeo instalado e ativado; será carregado ao entrar na sessão.".to_string()
    } else {
        "Suporte a vídeo já instalado e ativo.".to_string()
    };
    json!({
        "ok": enabled,
        "changed": changed,
        "firstRun": first_run,
        "enabled": enabled,
        "enabledNow": !was_enabled && enabled,
        "enabledVia": enabled_via,
        "active": active,
        "requiresSessionRestart": requires_restart,
        "versionMismatch": version_mismatch,
        "extensionVersion": EXT_VERSION,
        "runningVersion": running_version,
        "extDir": ext.to_string_lossy(),
        "dataDir": data.to_string_lossy(),
        "message": message,
    })
}

fn gsettings_set(key: &str, value: &str) -> Result<(), String> {
    util::run("gsettings", &["set", "org.gnome.desktop.background", key, value])
        .map(|_| ())
        .map_err(|e| format!("gsettings {key}: {e}"))
}

pub fn stop_video() -> Value {
    match call_method("StopVideo", &[]) {
        Ok(_) => json!({"ok": true, "message": "Vídeo ao vivo encerrado"}),
        Err(_) => json!({"ok": true, "message": "Nenhum vídeo ao vivo estava ativo"}),
    }
}

/// Salva o estado lido pela extensão (escala, velocidade, hwdec, monitores).
pub fn write_extension_state(scale: &str, speed: f64, hwdec: &str, monitors: &[i64]) {
    let dir = support_dir();
    let _ = util::ensure_dir(&dir);
    let path = dir.join("state.json");
    let mut state: Value = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));
    state["scaleMode"] = json!(scale);
    state["speed"] = json!(speed);
    state["hwdec"] = json!(hwdec);
    state["monitors"] = json!(monitors);
    let _ = std::fs::write(&path, serde_json::to_string(&state).unwrap_or_default());
}

/// Informa à extensão GNOME se a janela do Wallpcore deve receber o blur de
/// fundo (vidro fosco) e com qual raio. O arquivo manager.json é lido/monitorado
/// pela extensão; quando a v9 já está carregada, o D-Bus aplica na hora.
pub fn write_manager_visuals(transparent: bool, blur: bool, radius: u32, opacity: f64) {
    let dir = support_dir();
    let _ = util::ensure_dir(&dir);
    let path = dir.join("manager.json");
    let effective_blur = transparent && blur;
    let radius = radius.clamp(8, 96);
    let opacity = opacity.clamp(0.35, 1.0);
    let payload = json!({
        "transparent": transparent,
        "blur": effective_blur,
        "radius": radius,
        "opacity": opacity,
    });
    let text = serde_json::to_string(&payload).unwrap_or_default();
    let changed = std::fs::read_to_string(&path).map(|old| old != text).unwrap_or(true);
    if changed {
        let _ = std::fs::write(&path, text);
    }
    let _ = call_method(
        "SetManagerBlur",
        &[
            if effective_blur { "true" } else { "false" }.to_string(),
            radius.to_string(),
        ],
    );
}

pub fn apply_image(path: &str, scale: &str) -> Value {
    let _ = call_method("StopVideo", &[]);
    let uri = format!("file://{}", util::percent_encode(path));
    let mut errors = Vec::new();
    if let Err(e) = gsettings_set("picture-uri", &uri) {
        errors.push(e);
    }
    let _ = gsettings_set("picture-uri-dark", &uri);
    if let Err(e) = gsettings_set("picture-options", picture_option(scale)) {
        errors.push(e);
    }
    if errors.is_empty() {
        json!({"ok": true, "message": format!("Wallpaper aplicado (escala: {scale})")})
    } else {
        json!({"ok": false, "message": errors.join("; ")})
    }
}

pub fn apply_video(path: &str, scale: &str, hwdec: &str, monitors: &[i64]) -> Value {
    // Proteção contra versões antigas da extensão: nelas o encerramento
    // inesperado do mpv (arquivo incompatível) podia derrubar o gnome-shell.
    // Só aplica vídeo quando a extensão atual (EXT_VERSION) já estiver carregada.
    if let Some(version) = running_extension_version() {
        if version < EXT_VERSION {
            return json!({
                "ok": false,
                "requiresSessionRestart": true,
                "message": format!(
                    "A extensão de vídeo em execução é a v{version}. Reinicie a sessão (logout/login) para carregar a v{EXT_VERSION} atualizada e tente novamente."
                ),
            });
        }
    }
    let method = call_method(
        "SetVideoWithScale",
        &[gv_str(path), gv_str(scale)],
    );
    if method.is_ok() {
        let _ = call_method("SetHwdec", &[gv_str(hwdec)]);
        if !monitors.is_empty() {
            let list = monitors
                .iter()
                .map(|m| m.to_string())
                .collect::<Vec<_>>()
                .join(",");
            let _ = call_method("SetMonitors", &[gv_str(&list)]);
        } else {
            let _ = call_method("SetMonitors", &[gv_str("")]);
        }
        return json!({
            "ok": true,
            "message": format!("Vídeo aplicado (escala: {scale}, hwdec: {hwdec})"),
        });
    }
    // Compatibilidade com extensão antiga (v5/v6) ainda em memória.
    if call_method("SetVideo", &[gv_str(path)]).is_ok() {
        return json!({
            "ok": true,
            "requiresSessionRestart": false,
            "message": "Vídeo aplicado. Reinicie a sessão para habilitar escala/hwdec por D-Bus.",
        });
    }
    json!({
        "ok": false,
        "requiresSessionRestart": true,
        "message": "Não foi possível falar com a extensão. Reinicie a sessão (logout/login) ou instale o suporte a vídeo.",
    })
}

pub fn set_scale(scale: &str) -> Value {
    let image_ok = gsettings_set("picture-options", picture_option(scale)).is_ok();
    let video_ok = call_method("SetScaleMode", &[gv_str(scale)]).is_ok();
    json!({
        "ok": image_ok || video_ok,
        "scaleMode": scale,
        "message": format!("Escala aplicada: {scale}"),
    })
}

pub fn set_hwdec(hwdec: &str) -> Value {
    match call_method("SetHwdec", &[gv_str(hwdec)]) {
        Ok(_) => json!({"ok": true, "message": format!("Aceleração por hardware: {hwdec}")}),
        Err(_) => json!({
            "ok": false,
            "message": "A extensão em execução não suporta troca de hwdec ao vivo. Salvo para o próximo vídeo; reinicie a sessão para atualizar a extensão."
        }),
    }
}

pub fn set_monitors(monitors: &[i64]) -> Value {
    let list = monitors
        .iter()
        .map(|m| m.to_string())
        .collect::<Vec<_>>()
        .join(",");
    match call_method("SetMonitors", &[gv_str(&list)]) {
        Ok(_) => json!({"ok": true, "message": "Monitores atualizados"}),
        Err(e) => json!({"ok": false, "message": e}),
    }
}

// ---------------------------------------------------------------------------
// mpv IPC (velocidade, volume, mudo)
// ---------------------------------------------------------------------------

fn find_mpv_socket() -> Option<PathBuf> {
    let dir = util::runtime_dir();
    let mut best: Option<(u64, PathBuf)> = None;
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with("wpcore-mpv-") && name.ends_with(".sock") {
            let mtime = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            if best.as_ref().map(|(t, _)| mtime > *t).unwrap_or(true) {
                best = Some((mtime, entry.path()));
            }
        }
    }
    best.map(|(_, p)| p)
}

/// Envia vários comandos JSON ao mpv em uma única conexão.
pub fn send_mpv_commands(commands: &[Vec<Value>]) -> bool {
    use std::io::Write;
    let Some(socket) = find_mpv_socket() else {
        return false;
    };
    let Ok(mut stream) = std::os::unix::net::UnixStream::connect(&socket) else {
        return false;
    };
    for (i, command) in commands.iter().enumerate() {
        let line = json!({"command": command, "request_id": i + 1}).to_string();
        if stream.write_all(line.as_bytes()).is_err() || stream.write_all(b"\n").is_err() {
            return false;
        }
    }
    true
}

fn audio_file() -> PathBuf {
    support_dir().join("audio.json")
}

pub fn read_audio() -> (u32, bool) {
    let value: Option<Value> = std::fs::read_to_string(audio_file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok());
    match value {
        Some(v) => (
            v.get("volume").and_then(|x| x.as_u64()).unwrap_or(100) as u32,
            v.get("muted").and_then(|x| x.as_bool()).unwrap_or(true),
        ),
        None => (100, true),
    }
}

pub fn set_audio(volume: u32, muted: bool) -> Value {
    let volume = volume.min(130);
    let dir = support_dir();
    let _ = util::ensure_dir(&dir);
    let _ = std::fs::write(
        audio_file(),
        json!({"volume": volume, "muted": muted}).to_string(),
    );
    let applied = send_mpv_commands(&[
        vec![json!("set_property"), json!("volume"), json!(volume)],
        vec![json!("set_property"), json!("mute"), json!(muted)],
    ]);
    json!({
        "ok": true,
        "volume": volume,
        "muted": muted,
        "appliedLive": applied,
        "message": if muted { "Áudio silenciado".to_string() } else { format!("Volume: {volume}%") },
    })
}

/// Pausa/retoma o mpv do wallpaper sem encerrá-lo.
pub fn set_paused(paused: bool) -> Value {
    let applied = send_mpv_commands(&[vec![
        json!("set_property"),
        json!("pause"),
        json!(paused),
    ]]);
    json!({"ok": true, "paused": paused, "appliedLive": applied})
}

pub fn set_speed(speed: f64) -> Value {
    let value = ((speed.clamp(0.5, 2.0)) * 10.0).round() / 10.0;
    let ok = call_method("SetSpeed", &[format!("{value}")]).is_ok();
    let live = send_mpv_commands(&[vec![json!("set_property"), json!("speed"), json!(format!("{value}"))]]);
    json!({
        "ok": true,
        "speed": value,
        "appliedLive": ok || live,
        "message": format!("Velocidade: {:.1}x", value),
    })
}

// ---------------------------------------------------------------------------
// Bateria / ambiente
// ---------------------------------------------------------------------------

pub fn battery_status() -> (Option<u32>, bool) {
    let base = Path::new("/sys/class/power_supply");
    let Ok(read) = std::fs::read_dir(base) else {
        return (None, false);
    };
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("BAT") {
            continue;
        }
        let dir = entry.path();
        let capacity = std::fs::read_to_string(dir.join("capacity"))
            .ok()
            .and_then(|s| s.trim().parse::<u32>().ok());
        let status = std::fs::read_to_string(dir.join("status")).unwrap_or_default();
        let discharging = status.trim().eq_ignore_ascii_case("Discharging");
        return (capacity, discharging);
    }
    (None, false)
}

/// Decide se o vídeo de wallpaper deve pausar (tela cheia/janela maximizada/bateria).
pub fn should_pause(pause_fullscreen: bool, pause_maximized: bool, pause_on_battery: bool, battery_limit: u32) -> Value {
    let (battery, discharging) = battery_status();
    let mut reasons = Vec::new();
    if pause_fullscreen && fullscreen_window_present() {
        reasons.push("fullscreen");
    }
    if pause_maximized && maximized_window_present() {
        reasons.push("maximized");
    }
    if pause_on_battery && battery_limit > 0 && discharging {
        if let Some(level) = battery {
            if level <= battery_limit {
                reasons.push("battery");
            }
        }
    }
    json!({
        "shouldPause": !reasons.is_empty(),
        "reasons": reasons,
        "battery": battery,
        "discharging": discharging,
    })
}

fn fullscreen_window_present() -> bool {
    // Heurística leve: a janela ativa ocupa o monitor inteiro sem decoração.
    let Ok(out) = util::run(
        "gdbus",
        &[
            "call",
            "--session",
            "--dest",
            "org.gnome.Shell",
            "--object-path",
            "/org/gnome/Shell",
            "--method",
            "org.gnome.Shell.Eval",
            "global.display.focus_window && global.display.focus_window.is_fullscreen()",
        ],
    ) else {
        return false;
    };
    out.contains("(true,")
}

fn maximized_window_present() -> bool {
    let Ok(out) = util::run(
        "gdbus",
        &[
            "call",
            "--session",
            "--dest",
            "org.gnome.Shell",
            "--object-path",
            "/org/gnome/Shell",
            "--method",
            "org.gnome.Shell.Eval",
            "global.display.focus_window && global.display.focus_window.get_maximized() != 0",
        ],
    ) else {
        return false;
    };
    out.contains("(true,")
}

pub fn detect_environment() -> Value {
    let session = std::env::var("XDG_SESSION_TYPE").unwrap_or_else(|_| "desconhecida".into());
    let desktop = std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_else(|_| "desconhecido".into());
    let gnome = util::run("gnome-shell", &["--version"]).unwrap_or_default();
    let mut gpus: Vec<String> = Vec::new();
    if let Ok(read) = std::fs::read_dir("/sys/class/drm") {
        for entry in read.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("card") || name.contains('-') {
                continue;
            }
            let base = entry.path().join("device");
            let vendor = std::fs::read_to_string(base.join("vendor"))
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            let device = std::fs::read_to_string(base.join("device"))
                .map(|s| s.trim().to_string())
                .unwrap_or_default();
            let label = match vendor.as_str() {
                "0x10de" => "NVIDIA",
                "0x1002" => "AMD",
                "0x8086" => "Intel",
                _ => "Desconhecida",
            };
            gpus.push(format!("{label} ({device})"));
        }
    }
    let nvidia = util::which("nvidia-smi").is_some();
    let caps = crate::capabilities();
    let hwdec_options = json!([
        {"id": "auto-safe", "label": "Automático (recomendado)"},
        {"id": "vaapi", "label": "VA-API (Intel/AMD)"},
        {"id": "nvdec", "label": "NVDEC (NVIDIA)"},
        {"id": "no", "label": "Desativado — CPU (mais fluido em alguns casos)"},
    ]);
    json!({
        "sessionType": session,
        "desktop": desktop,
        "wayland": std::env::var("WAYLAND_DISPLAY").is_ok(),
        "gnome": gnome,
        "gpus": gpus,
        "nvidia": nvidia,
        "capabilities": caps,
        "hwdecOptions": hwdec_options,
        "wallpaper": status(),
        "gnomeInfo": crate::gnome::detect(),
    })
}
