use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

use serde_json::{json, Value};

use wpcore_core::convert::{self, ConvertPlan, VideoOptions};
use wpcore_core::net::{self, Peer};
use wpcore_core::settings::{self, Settings};
use wpcore_core::util;
use wpcore_core::update as updater;
use wpcore_core::{apps, archive, cloud, files, gnome, media, monitors, openwith, storage, trash, wallpaper};

use crate::state::{AppState, Job, UpdaterState};

fn s(params: &Value, key: &str) -> Option<String> {
    params.get(key).and_then(|v| v.as_str()).map(|v| v.to_string())
}

fn req_s(params: &Value, key: &str) -> Result<String, String> {
    s(params, key).ok_or_else(|| format!("parâmetro obrigatório ausente: {key}"))
}

fn b(params: &Value, key: &str, default: bool) -> bool {
    params.get(key).and_then(|v| v.as_bool()).unwrap_or(default)
}

fn u64_of(params: &Value, key: &str, default: u64) -> u64 {
    params.get(key).and_then(|v| v.as_u64()).unwrap_or(default)
}

fn paths_of(params: &Value, key: &str) -> Vec<PathBuf> {
    params
        .get(key)
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(PathBuf::from))
                .collect()
        })
        .unwrap_or_default()
}

fn to_value<T: serde::Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|e| e.to_string())
}

pub async fn dispatch(state: Arc<AppState>, method: &str, params: Value) -> Result<Value, String> {
    let params = if params.is_null() { json!({}) } else { params };
    match method {
        "app.info" => app_info(&state),
        "app.quit" => {
            std::thread::spawn(|| {
                std::thread::sleep(std::time::Duration::from_millis(250));
                std::process::exit(0);
            });
            Ok(json!({"ok": true}))
        }
        "app.relaunch" => app_relaunch(),
        "update.check" => update_check(&state, &params).await,
        "update.status" => to_value(state.updater.lock().unwrap().clone()),
        "update.download" => update_download(&state, &params),
        "update.install" => update_install(&state, &params),
        "env.detect" => Ok(wallpaper::detect_environment()),
        "gnome.detect" => Ok(gnome::detect()),
        "battery.status" => battery_status(),
        "settings.get" => {
            let settings = state.settings.lock().unwrap().clone();
            to_value(settings)
        }
        "settings.patch" => settings_patch(&state, &params),
        "settings.reset" => {
            let mut guard = state.settings.lock().unwrap();
            *guard = Settings::default();
            let _ = settings::save(&guard);
            wallpaper::write_manager_visuals(
                guard.window_transparent,
                guard.window_blur,
                guard.window_blur_radius,
                guard.window_opacity,
            );
            to_value(guard.clone())
        }
        "template.export" => template_export(&state),
        "template.import" => template_import(&state, &params),
        "shortcuts.save" => shortcuts_save(&state, &params),

        "storages.list" => Ok(json!({"storages": storage::list_storages()})),
        "places.list" => Ok(json!({"places": storage::list_places(), "home": util::home()})),
        "storage.mount" => {
            let uri = req_s(&params, "uri")?;
            let path = tokio::task::spawn_blocking(move || storage::mount_uri(&uri))
                .await
                .map_err(|e| e.to_string())??;
            Ok(json!({"ok": true, "path": path, "message": "Dispositivo montado"}))
        }

        "dir.list" => dir_list(&state, &params).await,
        "dir.counts" => {
            // Aceita um único `path` ou uma lista `paths` (pastas adicionadas) e soma as contagens.
            let mut paths: Vec<PathBuf> = Vec::new();
            if let Some(arr) = params.get("paths").and_then(|v| v.as_array()) {
                for v in arr {
                    if let Some(p) = v.as_str().map(str::trim).filter(|p| !p.is_empty()) {
                        let pb = PathBuf::from(p);
                        if !paths.contains(&pb) {
                            paths.push(pb);
                        }
                    }
                }
            }
            if paths.is_empty() {
                paths.push(PathBuf::from(req_s(&params, "path")?));
            }
            let counts = tokio::task::spawn_blocking(move || {
                let mut total: std::collections::HashMap<String, u64> = std::collections::HashMap::new();
                for p in paths {
                    for (k, v) in files::category_counts(&p) {
                        *total.entry(k).or_insert(0) += v;
                    }
                }
                total
            })
            .await
            .map_err(|e| e.to_string())?;
            Ok(json!({"counts": counts}))
        }
        "dir.category" => dir_category(&params).await,
        "dir.search" => dir_search(&params).await,
        "dir.mkdir" => dir_mkdir(&params).await,

        "file.rename" => file_rename(&params).await,
        "file.duplicate" => file_duplicate(&params).await,
        "file.copy" => file_transfer(&params, false).await,
        "file.move" => file_transfer(&params, true).await,
        "file.transferStart" => file_transfer_start(state.clone(), &params).await,
        "file.trash" => file_trash(&params).await,
        "file.deletePermanent" => file_delete_permanent(&params).await,
        "file.properties" => file_properties(&params).await,
        "file.open" => file_open(&params),
        "file.openTerminal" => file_open_terminal(&params),
        "openwith.apps" => openwith_apps(&params).await,
        "openwith.open" => openwith_open(&params).await,
        "file.duplicates" => file_duplicates(&params).await,
        "file.share" => file_share(&params),
        "dialog.pickFile" => dialog_pick_file(&params),
        "system.launch" => system_launch(&params),

        "cloud.accounts" => {
            let result = tokio::task::spawn_blocking(cloud::accounts_response)
                .await
                .map_err(|e| e.to_string())?;
            Ok(result)
        }
        "cloud.mount" => cloud_mount(&params).await,
        "cloud.unmount" => cloud_unmount(&params).await,
        "cloud.remove" => cloud_remove(&params).await,
        "cloud.addWebdav" => cloud_add_webdav(&params).await,
        "cloud.oauthStart" => cloud_oauth_start(&params).await,
        "cloud.oauthStatus" => cloud_oauth_status(&params),
        "cloud.oauthCancel" => cloud_oauth_cancel(&params),
        "cloud.oauthOpen" => cloud_oauth_open(&params),

        "trash.list" => Ok(json!({"items": trash::list()})),
        "trash.restore" => {
            let name = req_s(&params, "name")?;
            let message = tokio::task::spawn_blocking(move || trash::restore(&name))
                .await
                .map_err(|e| e.to_string())??;
            Ok(json!({"ok": true, "message": message}))
        }
        "trash.deletePermanent" => {
            let name = req_s(&params, "name")?;
            tokio::task::spawn_blocking(move || trash::delete_permanent(&name))
                .await
                .map_err(|e| e.to_string())??;
            Ok(json!({"ok": true, "message": "Item excluído permanentemente"}))
        }
        "trash.empty" => {
            let count = tokio::task::spawn_blocking(trash::empty)
                .await
                .map_err(|e| e.to_string())??;
            Ok(json!({"ok": true, "count": count, "message": format!("Lixeira esvaziada ({count} itens)")}))
        }

        "archive.formats" => Ok(json!({"formats": archive::formats()})),
        "archive.create" => archive_create(&params).await,
        "archive.extract" => archive_extract(&params).await,

        "convert.formats" => Ok(json!({
            "audio": convert::audio_formats(),
            "video": convert::video_formats(),
        })),
        "convert.audio" => convert_audio(&state, &params),
        "convert.video" => convert_video(&state, &params),
        "jobs.list" => Ok(json!({"jobs": state.jobs.lock().unwrap().clone()})),
        "jobs.clear" => {
            state.jobs.lock().unwrap().retain(|j| j.status == "running");
            Ok(json!({"ok": true}))
        }

        "preview.probe" => {
            let path = PathBuf::from(req_s(&params, "path")?);
            let info = tokio::task::spawn_blocking(move || media::probe(&path))
                .await
                .map_err(|e| e.to_string())??;
            to_value(info)
        }
        "preview.capture" => preview_capture(&params).await,

        "apps.scan" => apps_scan(&params).await,
        "apps.installed" => apps_installed().await,
        "apps.install" => apps_install(&params).await,
        "apps.uninstall" => apps_uninstall(&params).await,

        "wallpaper.apply" => wallpaper_apply(&state, &params),
        "wallpaper.stop" => Ok(wallpaper::stop_video()),
        "wallpaper.setScale" => {
            let scale = req_s(&params, "scale")?;
            let mut guard = state.settings.lock().unwrap();
            guard.wallpaper_scale = scale.clone();
            let _ = settings::save(&guard);
            Ok(wallpaper::set_scale(&scale))
        }
        "wallpaper.setSpeed" => {
            let value = params.get("speed").and_then(|v| v.as_f64()).unwrap_or(1.0);
            let result = wallpaper::set_speed(value);
            if let Some(v) = result.get("speed").and_then(|x| x.as_f64()) {
                let mut guard = state.settings.lock().unwrap();
                guard.speed = v;
                let _ = settings::save(&guard);
            }
            Ok(result)
        }
        "wallpaper.setAudio" => {
            let mut guard = state.settings.lock().unwrap();
            let volume = params
                .get("volume")
                .and_then(|v| v.as_u64())
                .map(|v| v as u32)
                .unwrap_or(guard.volume);
            let muted = params
                .get("muted")
                .and_then(|v| v.as_bool())
                .unwrap_or(guard.muted);
            guard.volume = volume;
            guard.muted = muted;
            let _ = settings::save(&guard);
            drop(guard);
            Ok(wallpaper::set_audio(volume, muted))
        }
        "wallpaper.setHwdec" => {
            let hwdec = req_s(&params, "hwdec")?;
            let mut guard = state.settings.lock().unwrap();
            guard.hwdec = hwdec.clone();
            let _ = settings::save(&guard);
            drop(guard);
            Ok(wallpaper::set_hwdec(&hwdec))
        }
        "wallpaper.setMonitors" => {
            let indices: Vec<i64> = params
                .get("monitors")
                .and_then(|v| v.as_array())
                .map(|arr| arr.iter().filter_map(|v| v.as_i64()).collect())
                .unwrap_or_default();
            let mut guard = state.settings.lock().unwrap();
            guard.monitors = indices.clone();
            let _ = settings::save(&guard);
            drop(guard);
            Ok(wallpaper::set_monitors(&indices))
        }
        "wallpaper.status" => Ok(wallpaper::status()),
        "wallpaper.installSupport" => {
            let info = wallpaper::install_video_support(crate::EXT_METADATA, crate::EXT_JS);
            *state.support_info.lock().unwrap() = info.clone();
            Ok(info)
        }
        "wallpaper.supportInfo" => Ok(state.support_info.lock().unwrap().clone()),
        "wallpaper.pauseCheck" => {
            let guard = state.settings.lock().unwrap();
            Ok(wallpaper::should_pause(
                guard.pause_fullscreen,
                guard.pause_maximized,
                guard.pause_on_battery,
                guard.battery_limit,
            ))
        }
        "wallpaper.setPaused" => Ok(wallpaper::set_paused(b(&params, "paused", false))),

        "monitors.list" => Ok(json!({"monitors": monitors::list_monitors()})),
        "workspaces.list" => Ok(monitors::list_workspaces()),

        "network.status" => Ok(network_status(&state)),
        "network.peers" => network_peers(&state),
        "network.setConfig" => network_set_config(&state, &params),
        "network.pair" => network_pair(&state, &params).await,
        "network.forget" => network_forget(&state, &params),
        "network.addManual" => network_add_manual(&state, &params),
        "network.browse" => network_browse(&state, &params).await,
        "network.download" => network_download(&state, &params).await,
        "network.upload" => network_upload(&state, &params).await,
        "network.sync" => network_sync(&state, &params).await,
        "network.mkdir" => network_mkdir(&state, &params).await,
        "network.delete" => network_delete(&state, &params).await,
        "network.rename" => network_rename(&state, &params).await,
        "network.detectFtp" | "network.detectSmb" => Ok(json!({
            "ok": false,
            "message": "Detecção automática de servidores FTP/SMB ainda não implementada. Use 'Criar' e informe host/porta/caminho.",
        })),

        other => Err(format!("método desconhecido: {other}")),
    }
}

// ---------------------------------------------------------------------------
// App / configurações
// ---------------------------------------------------------------------------

fn app_info(state: &Arc<AppState>) -> Result<Value, String> {
    let settings = state.settings.lock().unwrap().clone();
    Ok(json!({
        "name": wpcore_core::APP_NAME,
        "version": wpcore_core::APP_VERSION,
        "id": wpcore_core::APP_ID,
        "home": util::home(),
        "configDir": util::config_dir(),
        "dataDir": util::data_dir(),
        "cacheDir": util::cache_dir(),
        "port": state.port,
        "capabilities": wpcore_core::capabilities(),
        "settings": settings,
    }))
}

fn battery_status() -> Result<Value, String> {
    let (capacity, discharging) = wallpaper::battery_status();
    Ok(json!({"capacity": capacity, "discharging": discharging}))
}

fn app_relaunch() -> Result<Value, String> {
    let exe = std::env::current_exe().map_err(|e| format!("não foi possível localizar o binário: {e}"))?;
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(350));
        let _ = Command::new("sh")
            .arg("-c")
            .arg("sleep 1; exec \"$0\"")
            .arg(&exe)
            .spawn();
        cloud::shutdown_mounts();
        std::process::exit(0);
    });
    Ok(json!({"ok": true}))
}

// ---------------------------------------------------------------------------
// Atualizações (GitHub Releases)
// ---------------------------------------------------------------------------

async fn update_check(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let force = b(params, "force", false);
    let (interval_days, paused, disabled, last_check) = {
        let guard = state.settings.lock().unwrap();
        let days = match guard.update_interval_days {
            7 => 7,
            30 => 30,
            _ => 1,
        };
        (days, guard.update_paused, guard.update_disabled, guard.update_last_check)
    };
    if !force {
        if disabled || paused {
            return Ok(json!({
                "skipped": true,
                "reason": if disabled { "disabled" } else { "paused" },
                "intervalDays": interval_days,
                "lastCheck": last_check,
            }));
        }
        let now = util::now_secs();
        let interval_secs = interval_days * 24 * 3600;
        if last_check > 0 && now < last_check.saturating_add(interval_secs) {
            return Ok(json!({
                "skipped": true,
                "reason": "not-due",
                "intervalDays": interval_days,
                "lastCheck": last_check,
                "nextCheck": last_check.saturating_add(interval_secs),
            }));
        }
    }
    let mut result = tokio::task::spawn_blocking(updater::fetch_latest)
        .await
        .map_err(|e| e.to_string())??;
    let now = util::now_secs();
    {
        let mut guard = state.settings.lock().unwrap();
        guard.update_last_check = now;
        let _ = settings::save(&guard);
    }
    if let Some(obj) = result.as_object_mut() {
        obj.insert("checkedAt".into(), json!(now));
        obj.insert("intervalDays".into(), json!(interval_days));
        obj.insert("paused".into(), json!(paused));
        obj.insert("disabled".into(), json!(disabled));
    }
    Ok(result)
}

/// Confere se o arquivo é um pacote Debian/ar comum (assinatura `!<arch>\n` e
/// membro `debian-binary`), evitando instalar arquivos apenas renomeados.
fn is_deb_package(path: &std::path::Path) -> bool {
    use std::io::Read;
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut head = [0u8; 512];
    let n = file.read(&mut head).unwrap_or(0);
    let head = &head[..n];
    head.starts_with(b"!<arch>\n") && head.windows(b"debian-binary".len()).any(|w| w == b"debian-binary")
}

fn sanitize_update_name(raw: &str) -> Option<String> {
    let name = Path::new(raw).file_name()?.to_string_lossy().to_string();
    if name != raw || raw.is_empty() || raw.contains('/') || raw.contains('\\') || raw.contains("..") {
        return None;
    }
    let lower = name.to_lowercase();
    if lower.ends_with(".deb") || lower.ends_with(".appimage") {
        Some(name)
    } else {
        None
    }
}

fn update_download(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let url = req_s(params, "url")?;
    if !url.starts_with(updater::RELEASE_DOWNLOAD_PREFIX) {
        return Err("URL de atualização inválida (use a release oficial do GitHub)".into());
    }
    let raw_name = req_s(params, "name")?;
    let name = sanitize_update_name(&raw_name)
        .ok_or_else(|| "nome de arquivo de atualização inválido".to_string())?;
    let version = s(params, "version").unwrap_or_default();
    let total = u64_of(params, "size", 0);
    let sha256 = s(params, "sha256").unwrap_or_default();
    let dir = util::cache_dir().join("updates");
    util::ensure_dir(&dir).map_err(|e| format!("não foi possível criar {}: {e}", dir.display()))?;
    let dest = dir.join(&name);
    let dest_str = dest.to_string_lossy().to_string();

    {
        let current = state.updater.lock().unwrap();
        if current.status == "downloading" || current.status == "installing" {
            return Err("já existe um download ou instalação de atualização em andamento".into());
        }
    }

    // Se o arquivo já foi baixado em uma tentativa anterior (mesmo tamanho e
    // SHA-256 quando informado), reaproveita em vez de baixar novamente.
    // Symlinks nunca são reaproveitados nem sobrescritos.
    let regular_file = std::fs::symlink_metadata(&dest)
        .map(|m| m.file_type().is_file())
        .unwrap_or(false);
    if regular_file {
        let actual = std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0);
        let size_ok = total == 0 || actual == total;
        let hash_ok = sha256.is_empty()
            || files::sha256_file(&dest)
                .map(|got| got.eq_ignore_ascii_case(&sha256))
                .unwrap_or(false);
        if size_ok && hash_ok {
            let downloaded_msg = if name.to_lowercase().ends_with(".deb") {
                "Download concluído (100%) — pronto para instalar".to_string()
            } else {
                "Download concluído (100%) — substitua o AppImage manualmente pelo arquivo baixado".to_string()
            };
            let mut guard = state.updater.lock().unwrap();
            *guard = UpdaterState {
                status: "downloaded".into(),
                progress: 100.0,
                downloaded: actual,
                total: if total > 0 { total } else { actual },
                version,
                asset_name: name,
                path: dest_str,
                message: downloaded_msg,
                error: String::new(),
            };
            return Ok(json!({"ok": true, "already": true, "download": guard.clone()}));
        }
    }

    {
        let mut guard = state.updater.lock().unwrap();
        *guard = UpdaterState {
            status: "downloading".into(),
            progress: 0.0,
            downloaded: 0,
            total,
            version,
            asset_name: name.clone(),
            path: dest_str.clone(),
            message: "Iniciando download…".into(),
            error: String::new(),
        };
    }

    let state_thread = state.clone();
    let dest_thread = dest.clone();
    std::thread::spawn(move || {
        let progress_state = state_thread.clone();
        let mut on_progress = move |got: u64, total_now: u64| {
            let mut guard = progress_state.updater.lock().unwrap();
            if guard.status == "downloading" {
                let known_total = if total_now > 0 { total_now } else { guard.total };
                guard.total = known_total;
                guard.downloaded = if known_total > 0 { got.min(known_total) } else { got };
                guard.progress = if known_total > 0 {
                    ((got as f64 / known_total as f64) * 100.0).clamp(0.0, 99.5)
                } else {
                    0.0
                };
                guard.message = "Baixando atualização…".into();
            }
        };
        let result = updater::download_file(&url, &dest_thread, total, &sha256, &mut on_progress);
        let mut guard = state_thread.updater.lock().unwrap();
        match result {
            Ok(size) => {
                guard.status = "downloaded".into();
                guard.progress = 100.0;
                guard.downloaded = size;
                guard.total = if total > 0 { total } else { size };
                guard.message = if guard.asset_name.to_lowercase().ends_with(".deb") {
                    "Download concluído (100%) — pronto para instalar".into()
                } else {
                    "Download concluído (100%) — substitua o AppImage manualmente pelo arquivo baixado".into()
                };
                guard.error.clear();
            }
            Err(e) => {
                guard.status = "error".into();
                guard.message = e.clone();
                guard.error = e;
            }
        }
    });

    let guard = state.updater.lock().unwrap();
    Ok(json!({"ok": true, "already": false, "download": guard.clone()}))
}

fn update_install(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let updates_dir = util::cache_dir().join("updates");
    let path_str = s(params, "path")
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| state.updater.lock().unwrap().path.clone());
    if path_str.is_empty() {
        return Err("nenhuma atualização baixada para instalar".into());
    }
    let path = PathBuf::from(&path_str);
    // Rejeita symlinks e exige arquivo regular dentro da pasta de atualizações.
    let meta = std::fs::symlink_metadata(&path)
        .map_err(|_| "arquivo da atualização não encontrado".to_string())?;
    if !meta.file_type().is_file() {
        return Err("arquivo de atualização inválido".into());
    }
    let canon_dir = std::fs::canonicalize(&updates_dir)
        .map_err(|_| "pasta de atualizações inválida".to_string())?;
    let canon_path = std::fs::canonicalize(&path)
        .map_err(|_| "arquivo da atualização não encontrado".to_string())?;
    if canon_path.parent() != Some(canon_dir.as_path()) {
        return Err("arquivo de atualização inválido".into());
    }
    if !path_str.to_lowercase().ends_with(".deb") {
        return Err("a instalação automática é suportada apenas para o pacote .deb; para AppImage, substitua o arquivo manualmente".into());
    }
    if !is_deb_package(&canon_path) {
        return Err("o arquivo baixado não é um pacote .deb válido".into());
    }
    let install_path = canon_path;
    if util::which("pkexec").is_none() {
        return Err("pkexec não encontrado (instale policykit-1)".into());
    }
    {
        let mut guard = state.updater.lock().unwrap();
        if guard.status == "installing" {
            return Err("já existe uma instalação de atualização em andamento".into());
        }
        guard.status = "installing".into();
        guard.progress = 100.0;
        guard.path = path_str.clone();
        guard.message = "Instalando atualização (autorize no PolicyKit)…".into();
        guard.error.clear();
    }
    let state_thread = state.clone();
    std::thread::spawn(move || {
        let output = if util::which("apt-get").is_some() {
            Command::new("pkexec")
                .arg("apt-get")
                .arg("install")
                .arg("-y")
                .arg(&install_path)
                .env("DEBIAN_FRONTEND", "noninteractive")
                .output()
        } else {
            Command::new("pkexec").arg("dpkg").arg("-i").arg(&install_path).output()
        };
        let mut guard = state_thread.updater.lock().unwrap();
        match output {
            Ok(out) if out.status.success() => {
                guard.status = "installed".into();
                guard.progress = 100.0;
                guard.message = "Atualização instalada. Reinicie o Wallpcore Manager para usar a nova versão.".into();
                guard.error.clear();
            }
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let detail = if !stderr.is_empty() { stderr } else { stdout };
                let tail = detail.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("erro desconhecido").trim().to_string();
                guard.status = "error".into();
                guard.error = detail;
                guard.message = format!("Falha ao instalar atualização: {tail}");
            }
            Err(e) => {
                guard.status = "error".into();
                guard.error = e.to_string();
                guard.message = format!("Falha ao executar a instalação: {e}");
            }
        }
    });
    Ok(json!({"ok": true, "message": "Instalação iniciada"}))
}

fn settings_patch(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let patch = params.get("patch").cloned().unwrap_or_else(|| json!({}));
    let mut guard = state.settings.lock().unwrap();
    settings::apply_patch(&mut guard, &patch)?;
    if !matches!(guard.update_interval_days, 1 | 7 | 30) {
        guard.update_interval_days = 1;
    }
    settings::save(&guard)?;
    let updated = guard.clone();
    drop(guard);
    let touches_window = ["windowTransparent", "windowBlur", "windowBlurRadius", "windowOpacity"]
        .iter()
        .any(|k| patch.get(*k).is_some());
    if touches_window {
        wallpaper::write_manager_visuals(
            updated.window_transparent,
            updated.window_blur,
            updated.window_blur_radius,
            updated.window_opacity,
        );
    }
    if patch.get("peer").is_some() || patch.get("peerRoot").is_some() {
        sync_discovery(state, &updated);
    }
    to_value(updated)
}

fn sync_discovery(state: &Arc<AppState>, settings: &Settings) {
    let mut discovery = state.discovery.lock().unwrap();
    discovery.update(
        &settings.peer.name,
        !settings.peer.password.is_empty(),
        settings.peer.allow_write,
    );
}

fn template_export(state: &Arc<AppState>) -> Result<Value, String> {
    let settings = state.settings.lock().unwrap().clone();
    let template = settings::export_template(&settings);
    let stamp = util::now_iso().replace(':', "-");
    let dir = dirs_downloads().unwrap_or_else(|| util::home());
    let path = dir.join(format!("wallpcore-template-{stamp}.json"));
    let text = serde_json::to_string_pretty(&template).map_err(|e| e.to_string())?;
    let saved = std::fs::write(&path, &text).ok().map(|_| path.to_string_lossy().to_string());
    Ok(json!({
        "template": template,
        "text": text,
        "path": saved,
        "message": saved
            .as_ref()
            .map(|p| format!("Template exportado para {p}"))
            .unwrap_or_else(|| "Template gerado (não foi possível salvar em Downloads)".into()),
    }))
}

fn dirs_downloads() -> Option<PathBuf> {
    if let Some(dir) = gnome::user_dir("XDG_DOWNLOAD_DIR") {
        if dir.is_dir() {
            return Some(dir);
        }
    }
    let dir = util::home().join("Downloads");
    if dir.is_dir() { Some(dir) } else { None }
}

fn template_import(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let text = if let Some(text) = s(params, "text") {
        text
    } else if let Some(path) = s(params, "path") {
        std::fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))?
    } else if let Some(value) = params.get("value") {
        serde_json::to_string(value).map_err(|e| e.to_string())?
    } else {
        return Err("informe o texto ou o caminho do template".into());
    };
    let imported = settings::import_template(&text)?;
    let mut guard = state.settings.lock().unwrap();
    *guard = imported;
    settings::save(&guard)?;
    let updated = guard.clone();
    drop(guard);
    sync_discovery(state, &updated);
    Ok(json!({
        "settings": updated,
        "message": "Template importado. Preferências atualizadas.",
    }))
}

fn shortcuts_save(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let shortcuts = params
        .get("shortcuts")
        .cloned()
        .ok_or("parâmetro shortcuts ausente")?;
    let mut guard = state.settings.lock().unwrap();
    settings::apply_patch(&mut guard, &json!({"shortcuts": shortcuts}))?;
    settings::save(&guard)?;
    to_value(guard.shortcuts.clone())
}

// ---------------------------------------------------------------------------
// Navegação / arquivos
// ---------------------------------------------------------------------------

async fn dir_list(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let raw = s(params, "path").filter(|p| !p.is_empty());
    let path = match raw.clone() {
        Some(p) => PathBuf::from(p),
        None => util::home(),
    };
    let show_hidden = b(params, "showHidden", false);
    let path_clone = path.clone();
    let target = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let listing = files::list_dir(&path_clone, show_hidden)?;
        let usage = storage::disk_usage(&path_clone);
        let mut value = to_value(listing)?;
        value["usage"] = json!({"total": usage.0, "used": usage.1, "free": usage.2});
        Ok(value)
    })
    .await
    .map_err(|e| e.to_string())??;
    if raw.is_some() {
        let mut guard = state.settings.lock().unwrap();
        guard.last_dir = path.to_string_lossy().to_string();
        let _ = settings::save(&guard);
    }
    Ok(target)
}

async fn dir_category(params: &Value) -> Result<Value, String> {
    let root = PathBuf::from(req_s(params, "path")?);
    let category = req_s(params, "category")?;
    let limit = u64_of(params, "limit", 3000) as usize;
    let entries = tokio::task::spawn_blocking(move || files::list_category(&root, &category, limit))
        .await
        .map_err(|e| e.to_string())?;
    Ok(json!({"entries": entries}))
}

async fn dir_search(params: &Value) -> Result<Value, String> {
    let root = PathBuf::from(req_s(params, "root")?);
    let query = s(params, "query").unwrap_or_default();
    let category = s(params, "category");
    let limit = u64_of(params, "limit", 500) as usize;
    let entries = tokio::task::spawn_blocking(move || {
        files::search(&root, &query, category.as_deref(), limit)
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(json!({"entries": entries}))
}

async fn dir_mkdir(params: &Value) -> Result<Value, String> {
    let parent = PathBuf::from(req_s(params, "path")?);
    let name = req_s(params, "name")?;
    if name.trim().is_empty() || name.contains('/') {
        return Err("nome de pasta inválido".into());
    }
    let created = parent.join(name.trim());
    let created_clone = created.clone();
    tokio::task::spawn_blocking(move || std::fs::create_dir_all(&created_clone))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(json!({"path": created.to_string_lossy(), "message": "Pasta criada"}))
}

async fn file_rename(params: &Value) -> Result<Value, String> {
    let path = PathBuf::from(req_s(params, "path")?);
    let name = req_s(params, "name")?;
    let new_path = tokio::task::spawn_blocking(move || files::rename_path(&path, &name))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({"path": new_path.to_string_lossy(), "message": "Renomeado"}))
}

async fn file_duplicate(params: &Value) -> Result<Value, String> {
    let path = PathBuf::from(req_s(params, "path")?);
    let new_path = tokio::task::spawn_blocking(move || files::duplicate_path(&path))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({"path": new_path.to_string_lossy(), "message": "Cópia criada"}))
}

async fn file_transfer(params: &Value, cut: bool) -> Result<Value, String> {
    let sources = paths_of(params, "paths");
    let dest_dir = PathBuf::from(req_s(params, "destDir")?);
    if sources.is_empty() {
        return Err("nenhum arquivo selecionado".into());
    }
    let done = tokio::task::spawn_blocking(move || -> Result<Vec<String>, String> {
        if !dest_dir.is_dir() {
            return Err(format!("destino inválido: {}", dest_dir.display()));
        }
        let mut out = Vec::new();
        for src in sources {
            let Some(name) = src.file_name() else { continue };
            let name_string = name.to_string_lossy().to_string();
            let mut dst = dest_dir.join(name);
            if cut && src.parent() == Some(dest_dir.as_path()) {
                continue;
            }
            if dst.exists() {
                let (stem, ext) = util::split_name(&name_string);
                dst = util::unique_path(&dest_dir, &stem, &ext);
            }
            if cut {
                files::move_path(&src, &dst)?;
            } else {
                files::copy_path(&src, &dst)?;
            }
            out.push(dst.to_string_lossy().to_string());
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(json!({
        "count": done.len(),
        "paths": done,
        "message": format!("{} item(ns) {}", done.len(), if cut { "movido(s)" } else { "copiado(s)" }),
    }))
}

fn set_transfer_progress(state: &Arc<AppState>, job_id: u64, progress: f64, message: String) {
    let mut jobs = state.jobs.lock().unwrap();
    if let Some(job) = jobs.iter_mut().find(|j| j.id == job_id) {
        job.progress = progress.clamp(0.0, 0.99);
        job.message = message;
    }
}

fn finish_transfer(state: &Arc<AppState>, job_id: u64, ok: bool, message: String) {
    let mut jobs = state.jobs.lock().unwrap();
    if let Some(job) = jobs.iter_mut().find(|j| j.id == job_id) {
        job.progress = 1.0;
        job.status = if ok { "done".into() } else { "error".into() };
        job.message = message;
    }
}

/// Inicia uma cópia/movimentação em segundo plano com progresso (job id) para a
/// barra de progresso exibida no canto inferior direito da área de arquivos.
async fn file_transfer_start(state: Arc<AppState>, params: &Value) -> Result<Value, String> {
    let sources = paths_of(params, "paths");
    let dest_dir = PathBuf::from(req_s(params, "destDir")?);
    let cut = b(params, "cut", false);
    if sources.is_empty() {
        return Err("nenhum arquivo selecionado".into());
    }
    if !dest_dir.is_dir() {
        return Err(format!("destino inválido: {}", dest_dir.display()));
    }
    let job_id = state.new_job_id();
    let verb = if cut { "Movendo" } else { "Copiando" };
    let label = format!("{verb} {} item(ns)", sources.len());
    let job = Job {
        id: job_id,
        kind: if cut { "move".into() } else { "copy".into() },
        label: label.clone(),
        input: sources
            .iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect::<Vec<_>>()
            .join("\n"),
        output: dest_dir.to_string_lossy().to_string(),
        status: "running".into(),
        progress: 0.0,
        message: "Calculando tamanho…".into(),
        started_at: util::now_secs(),
    };
    state.jobs.lock().unwrap().push(job);

    let worker_state = state.clone();
    let worker_sources = sources.clone();
    let worker_dest = dest_dir.clone();
    tokio::task::spawn_blocking(move || {
        let (total_bytes, total_items) = files::measure_paths(&worker_sources);
        let total_items = total_items.max(1);
        let mut done_bytes = 0u64;
        let mut done_items = 0u64;
        let mut moved: Vec<String> = Vec::new();
        let ratio = |done_bytes: u64, done_items: u64| -> f64 {
            if total_bytes > 0 {
                done_bytes as f64 / total_bytes as f64
            } else {
                done_items as f64 / total_items as f64
            }
        };
        let mut error: Option<String> = None;
        for src in &worker_sources {
            let Some(name) = src.file_name() else { continue };
            let name_string = name.to_string_lossy().to_string();
            let mut dst = worker_dest.join(name);
            if cut && src.parent() == Some(worker_dest.as_path()) {
                continue;
            }
            if dst.exists() {
                let (stem, ext) = util::split_name(&name_string);
                dst = util::unique_path(&worker_dest, &stem, &ext);
            }
            let (src_bytes, src_items) = files::measure_path(src);
            if cut {
                if std::fs::rename(src, &dst).is_ok() {
                    done_bytes += src_bytes;
                    done_items += src_items;
                    moved.push(dst.to_string_lossy().to_string());
                    set_transfer_progress(
                        &worker_state,
                        job_id,
                        ratio(done_bytes, done_items),
                        format!("Movendo {name_string}"),
                    );
                    continue;
                }
            }
            let action = if cut { "Movendo" } else { "Copiando" };
            set_transfer_progress(
                &worker_state,
                job_id,
                ratio(done_bytes, done_items),
                format!("{action} {name_string}"),
            );
            let mut on_chunk = |bytes: u64| {
                done_bytes += bytes;
                set_transfer_progress(
                    &worker_state,
                    job_id,
                    ratio(done_bytes, done_items),
                    format!("{action} {name_string}"),
                );
            };
            let copy_result = files::copy_path_with_progress(src, &dst, &mut on_chunk);
            if let Err(e) = copy_result {
                error = Some(e);
                break;
            }
            if cut {
                if let Err(e) = files::remove_path(src) {
                    error = Some(format!("copiado, mas não foi possível remover a origem: {e}"));
                    break;
                }
            }
            done_items += src_items;
            moved.push(dst.to_string_lossy().to_string());
            set_transfer_progress(
                &worker_state,
                job_id,
                ratio(done_bytes, done_items),
                format!("{action} {name_string}"),
            );
        }
        match error {
            Some(e) => finish_transfer(&worker_state, job_id, false, format!("Erro: {e}")),
            None => finish_transfer(
                &worker_state,
                job_id,
                true,
                format!(
                    "{} item(ns) {}",
                    moved.len(),
                    if cut { "movido(s)" } else { "copiado(s)" }
                ),
            ),
        }
    });

    Ok(json!({
        "jobId": job_id,
        "label": label,
        "count": sources.len(),
        "cut": cut,
    }))
}

async fn file_trash(params: &Value) -> Result<Value, String> {
    let paths = paths_of(params, "paths");
    if paths.is_empty() {
        return Err("nenhum arquivo selecionado".into());
    }
    let messages = tokio::task::spawn_blocking(move || -> Result<Vec<String>, String> {
        let mut out = Vec::new();
        for path in paths {
            out.push(trash::move_to_trash(&path)?);
        }
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(json!({"count": messages.len(), "message": format!("{} item(ns) enviado(s) para a lixeira", messages.len())}))
}

async fn file_delete_permanent(params: &Value) -> Result<Value, String> {
    let paths = paths_of(params, "paths");
    if paths.is_empty() {
        return Err("nenhum arquivo selecionado".into());
    }
    let count = tokio::task::spawn_blocking(move || -> Result<usize, String> {
        let mut count = 0;
        for path in paths {
            files::remove_path(&path)?;
            count += 1;
        }
        Ok(count)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(json!({"count": count, "message": format!("{count} item(ns) excluído(s) permanentemente")}))
}

async fn file_properties(params: &Value) -> Result<Value, String> {
    let path = PathBuf::from(req_s(params, "path")?);
    let info = tokio::task::spawn_blocking(move || files::properties(&path))
        .await
        .map_err(|e| e.to_string())??;
    Ok(info)
}

fn file_open(params: &Value) -> Result<Value, String> {
    let path = req_s(params, "path")?;
    Command::new("xdg-open")
        .arg(&path)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("xdg-open: {e}"))?;
    Ok(json!({"ok": true}))
}

async fn openwith_apps(params: &Value) -> Result<Value, String> {
    let mime = if let Some(m) = s(params, "mime").filter(|m| !m.trim().is_empty()) {
        m.trim().to_string()
    } else if let Some(p) = s(params, "path").filter(|p| !p.trim().is_empty()) {
        let pb = PathBuf::from(&p);
        let is_dir = pb.is_dir();
        let name = pb
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let (_, ext) = util::split_name(&name);
        files::mime_for(&ext, is_dir)
    } else {
        String::new()
    };
    let mime_for_task = mime.clone();
    let (apps, default_id) = tokio::task::spawn_blocking(move || openwith::list_for(&mime_for_task))
        .await
        .map_err(|e| e.to_string())?;
    Ok(serde_json::json!({
        "mime": mime,
        "apps": apps,
        "defaultId": default_id,
    }))
}

async fn openwith_open(params: &Value) -> Result<Value, String> {
    let app = req_s(params, "app")?;
    let mut paths = paths_of(params, "paths");
    if let Some(p) = s(params, "path").filter(|p| !p.trim().is_empty()) {
        let pb = PathBuf::from(p);
        if !paths.contains(&pb) {
            paths.push(pb);
        }
    }
    let path_list: Vec<String> = paths
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    if path_list.is_empty() {
        return Err("nenhum arquivo informado".into());
    }
    let remember = b(params, "remember", false);
    let mime = s(params, "mime").unwrap_or_default();
    let app_for_task = app.clone();
    let name = tokio::task::spawn_blocking(move || openwith::launch_with(&app_for_task, &path_list))
        .await
        .map_err(|e| e.to_string())??;
    let mut message = format!("Abrindo com {name}");
    if remember && !mime.trim().is_empty() {
        if let Err(e) = openwith::set_default(&app, mime.trim()) {
            message = format!("Abrindo com {name} (não foi possível definir como padrão: {e})");
        } else {
            message = format!("Abrindo com {name} · padrão para {mime}");
        }
    }
    Ok(serde_json::json!({"ok": true, "app": app, "name": name, "message": message}))
}

fn file_open_terminal(params: &Value) -> Result<Value, String> {
    let raw = req_s(params, "path")?;
    let p = PathBuf::from(&raw);
    let dir = if p.is_dir() {
        p
    } else {
        p.parent().map(|x| x.to_path_buf()).unwrap_or_else(util::home)
    };
    if !dir.is_dir() {
        return Err(format!("diretório inválido: {}", dir.display()));
    }
    let dir_s = dir.to_string_lossy().to_string();
    let mut candidates: Vec<(String, Vec<String>)> = Vec::new();
    if let Ok(term) = std::env::var("TERMINAL") {
        let term = term.trim().to_string();
        if !term.is_empty() {
            candidates.push((term, Vec::new()));
        }
    }
    let fixed: [(&str, Vec<String>); 11] = [
        ("x-terminal-emulator", vec![]),
        ("gnome-terminal", vec![format!("--working-directory={dir_s}")]),
        ("kgx", vec![format!("--working-directory={dir_s}")]),
        ("konsole", vec!["--workdir".into(), dir_s.clone()]),
        ("xfce4-terminal", vec![format!("--working-directory={dir_s}")]),
        ("tilix", vec![format!("--working-directory={dir_s}")]),
        ("kitty", vec!["--directory".into(), dir_s.clone()]),
        ("alacritty", vec!["--working-directory".into(), dir_s.clone()]),
        ("foot", vec![format!("--working-directory={dir_s}")]),
        ("wezterm", vec!["start".into(), "--cwd".into(), dir_s.clone()]),
        ("xterm", vec![]),
    ];
    for (program, args) in fixed {
        candidates.push((program.to_string(), args));
    }
    let mut last_err: Option<String> = None;
    for (program, args) in candidates {
        if util::which(&program).is_none() {
            continue;
        }
        match Command::new(&program)
            .args(&args)
            .current_dir(&dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            Ok(_) => {
                return Ok(json!({"ok": true, "terminal": program, "dir": dir_s}));
            }
            Err(e) => last_err = Some(format!("{program}: {e}")),
        }
    }
    Err(last_err.unwrap_or_else(|| {
        "nenhum emulador de terminal encontrado (instale gnome-terminal, konsole, xfce4-terminal ou x-terminal-emulator)".into()
    }))
}

fn dialog_pick_file(params: &Value) -> Result<Value, String> {
    let title = s(params, "title").unwrap_or_else(|| "Escolher arquivo".into());
    let start = s(params, "start").unwrap_or_default();
    let filter = s(params, "filter").unwrap_or_default();
    if util::which("zenity").is_some() {
        let mut cmd = Command::new("zenity");
        cmd.arg("--file-selection").arg("--title").arg(&title);
        if !start.is_empty() {
            cmd.arg(format!("--filename={start}"));
        }
        if !filter.is_empty() {
            cmd.arg("--file-filter").arg(&filter);
        }
        let out = cmd.output().map_err(|e| format!("zenity: {e}"))?;
        if out.status.success() {
            let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if path.is_empty() {
                return Ok(json!({"cancelled": true}));
            }
            return Ok(json!({"path": path}));
        }
        if out.status.code() == Some(1) {
            return Ok(json!({"cancelled": true}));
        }
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() { "seletor de arquivos cancelado".into() } else { err });
    }
    if util::which("kdialog").is_some() {
        let mut cmd = Command::new("kdialog");
        cmd.arg("--title").arg(&title).arg("--getopenfilename");
        cmd.arg(if start.is_empty() { util::home() } else { PathBuf::from(&start) });
        if !filter.is_empty() {
            cmd.arg(filter);
        }
        let out = cmd.output().map_err(|e| format!("kdialog: {e}"))?;
        if out.status.success() {
            let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if path.is_empty() {
                return Ok(json!({"cancelled": true}));
            }
            return Ok(json!({"path": path}));
        }
        if out.status.code() == Some(1) {
            return Ok(json!({"cancelled": true}));
        }
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() { "seletor de arquivos cancelado".into() } else { err });
    }
    Err("nenhum seletor de arquivos gráfico encontrado (instale zenity ou kdialog). Digite o caminho manualmente.".into())
}

fn file_share(params: &Value) -> Result<Value, String> {
    let paths = paths_of(params, "paths");
    if paths.is_empty() {
        return Err("nenhum arquivo selecionado".into());
    }
    let target = s(params, "target").unwrap_or_else(|| "email".into());
    match target.as_str() {
        "email" => {
            let mut cmd = Command::new("xdg-email");
            for p in &paths {
                cmd.arg("--attach").arg(p);
            }
            cmd.stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("xdg-email indisponível: {e}"))?;
            Ok(json!({"ok": true, "message": "Cliente de e-mail aberto com os anexos"}))
        }
        "bluetooth" => {
            if util::which("bluetooth-sendto").is_none() {
                return Ok(json!({
                    "ok": false,
                    "message": "Envio por Bluetooth requer o pacote bluez-tools (bluetooth-sendto). Instale-o ou use o compartilhamento do sistema."
                }));
            }
            let mut cmd = Command::new("bluetooth-sendto");
            for p in &paths {
                cmd.arg(p);
            }
            cmd.stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("bluetooth-sendto: {e}"))?;
            Ok(json!({"ok": true, "message": "Seletor de dispositivos Bluetooth aberto"}))
        }
        other => Err(format!("destino de compartilhamento não suportado: {other}")),
    }
}

async fn cloud_mount(params: &Value) -> Result<Value, String> {
    let id = req_s(params, "id")?;
    let path = tokio::task::spawn_blocking(move || cloud::mount_account(&id))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({"ok": true, "path": path, "message": "Conta montada"}))
}

async fn cloud_unmount(params: &Value) -> Result<Value, String> {
    let id = req_s(params, "id")?;
    let message = tokio::task::spawn_blocking(move || cloud::unmount_account(&id))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({"ok": true, "message": message}))
}

async fn cloud_remove(params: &Value) -> Result<Value, String> {
    let id = req_s(params, "id")?;
    let message = tokio::task::spawn_blocking(move || cloud::remove_account(&id))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({"ok": true, "message": message}))
}

async fn cloud_add_webdav(params: &Value) -> Result<Value, String> {
    let label = s(params, "label").unwrap_or_default();
    let url = req_s(params, "url")?;
    let user = s(params, "user").unwrap_or_default();
    let pass = s(params, "pass").unwrap_or_default();
    let vendor = s(params, "vendor").unwrap_or_default();
    let account = tokio::task::spawn_blocking(move || cloud::add_webdav(&label, &url, &user, &pass, &vendor))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({"ok": true, "account": account, "message": "Conta adicionada"}))
}

async fn cloud_oauth_start(params: &Value) -> Result<Value, String> {
    let provider = req_s(params, "provider")?;
    let label = s(params, "label").unwrap_or_default();
    let session = tokio::task::spawn_blocking(move || cloud::oauth_start(&provider, &label))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({"ok": true, "session": session}))
}

fn cloud_oauth_status(params: &Value) -> Result<Value, String> {
    let id = req_s(params, "id")?;
    let session = cloud::oauth_status(&id)?;
    Ok(json!({"ok": true, "session": session}))
}

fn cloud_oauth_cancel(params: &Value) -> Result<Value, String> {
    let id = req_s(params, "id")?;
    cloud::oauth_cancel(&id)?;
    Ok(json!({"ok": true}))
}

fn cloud_oauth_open(params: &Value) -> Result<Value, String> {
    let id = req_s(params, "id")?;
    cloud::oauth_open_url(&id)?;
    Ok(json!({"ok": true, "message": "Link de autorização aberto no navegador"}))
}

fn system_launch(params: &Value) -> Result<Value, String> {
    let program = req_s(params, "program")?;
    let allowed = [
        "gnome-control-center",
        "nautilus",
        "gnome-disks",
        "gnome-system-monitor",
        "gnome-extensions-app",
        "file-roller",
        "xdg-open",
    ];
    if !allowed.contains(&program.as_str()) {
        return Err(format!("programa não permitido: {program}"));
    }
    let mut cmd = Command::new(&program);
    if let Some(args) = params.get("args").and_then(|v| v.as_array()) {
        for a in args {
            if let Some(text) = a.as_str() {
                if text.len() <= 128 && !text.starts_with('-') {
                    cmd.arg(text);
                }
            }
        }
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("{program}: {e}"))?;
    Ok(json!({"ok": true}))
}

async fn file_duplicates(params: &Value) -> Result<Value, String> {
    let roots = paths_of(params, "roots");
    let max_files = u64_of(params, "maxFiles", 20000) as usize;
    let groups = tokio::task::spawn_blocking(move || files::find_duplicates(&roots, max_files))
        .await
        .map_err(|e| e.to_string())?;
    let duplicate_files: usize = groups
        .iter()
        .map(|g| g.get("files").and_then(|f| f.as_array()).map(|a| a.len().saturating_sub(1)).unwrap_or(0))
        .sum();
    Ok(json!({"groups": groups, "duplicateFiles": duplicate_files}))
}

// ---------------------------------------------------------------------------
// Arquivos compactados
// ---------------------------------------------------------------------------

async fn archive_create(params: &Value) -> Result<Value, String> {
    let paths = paths_of(params, "paths");
    let dest_dir = PathBuf::from(req_s(params, "destDir")?);
    let name = s(params, "name").unwrap_or_default();
    let format = req_s(params, "format")?;
    let dest = tokio::task::spawn_blocking(move || archive::create(&paths, &dest_dir, &name, &format))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({"path": dest.to_string_lossy(), "message": format!("Arquivo criado: {}", dest.file_name().unwrap_or_default().to_string_lossy())}))
}

async fn archive_extract(params: &Value) -> Result<Value, String> {
    let archive_path = PathBuf::from(req_s(params, "archive")?);
    let mode = s(params, "mode").unwrap_or_else(|| "here".into());
    let dest = match mode.as_str() {
        // "aqui": extrai diretamente na pasta onde o arquivo compactado está.
        "here" => archive_path
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| PathBuf::from(".")),
        // "pasta": cria uma pasta com o nome do arquivo.
        "folder" => archive::default_extract_dir(&archive_path),
        // "para": pasta escolhida pelo usuário.
        _ => PathBuf::from(req_s(params, "destDir")?),
    };
    let dest_clone = dest.clone();
    let archive_clone = archive_path.clone();
    tokio::task::spawn_blocking(move || archive::extract(&archive_clone, &dest_clone))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({"path": dest.to_string_lossy(), "message": format!("Extraído em {}", dest.display())}))
}

// ---------------------------------------------------------------------------
// Conversão
// ---------------------------------------------------------------------------

fn convert_audio(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let input = PathBuf::from(req_s(params, "input")?);
    let format = req_s(params, "format")?;
    let bitrate = u64_of(params, "bitrate", 192) as u32;
    let out_dir = s(params, "outDir")
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| convert::default_output_dir(&input));
    let plan = convert::audio_plan(&input, &out_dir, &format, bitrate)?;
    start_job(state, "audio", &input, plan)
}

fn convert_video(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let input = PathBuf::from(req_s(params, "input")?);
    let format = req_s(params, "format")?;
    let mode = s(params, "mode").unwrap_or_else(|| "vbr".into());
    let crf = u64_of(params, "crf", 23) as u32;
    let bitrate = u64_of(params, "bitrate", 6000) as u32;
    let resolution = s(params, "resolution").unwrap_or_else(|| "original".into());
    let fps = u64_of(params, "fps", 0) as u32;
    let audio_bitrate = u64_of(params, "audioBitrate", 192) as u32;
    let out_dir = s(params, "outDir")
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| convert::default_output_dir(&input));
    let opts = VideoOptions {
        format: &format,
        mode: &mode,
        crf,
        bitrate_kbps: bitrate,
        resolution: &resolution,
        audio_bitrate_kbps: audio_bitrate,
        fps,
    };
    let plan = convert::video_plan(&input, &out_dir, &opts)?;
    start_job(state, "video", &input, plan)
}

fn start_job(state: &Arc<AppState>, kind: &str, input: &Path, plan: ConvertPlan) -> Result<Value, String> {
    let id = state.new_job_id();
    let label = format!(
        "{} {} → {}",
        if kind == "audio" { "Áudio" } else { "Vídeo" },
        input.file_name().unwrap_or_default().to_string_lossy(),
        plan.output_name
    );
    let job = Job {
        id,
        kind: kind.to_string(),
        label: label.clone(),
        input: input.to_string_lossy().to_string(),
        output: plan.output.clone(),
        status: "running".into(),
        progress: 0.0,
        message: "Convertendo…".into(),
        started_at: util::now_secs(),
    };
    state.jobs.lock().unwrap().push(job.clone());
    let state_for_thread = state.clone();
    let job_for_thread = job.clone();
    std::thread::spawn(move || {
        let mut command = Command::new(&plan.program);
        command
            .args(&plan.args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = match command.spawn() {
            Ok(c) => c,
            Err(e) => {
                update_job(&state_for_thread, id, |j| {
                    j.status = "error".into();
                    j.message = format!("falha ao iniciar ffmpeg: {e}");
                });
                return;
            }
        };
        // stderr em thread separada para não travar o pipe.
        let stderr = child.stderr.take();
        let err_handle = std::thread::spawn(move || {
            let mut text = String::new();
            if let Some(mut err) = stderr {
                let mut buf = String::new();
                let _ = err.read_to_string(&mut buf);
                let lines: Vec<&str> = buf.lines().collect();
                let start = lines.len().saturating_sub(6);
                text = lines[start..].join("\n");
            }
            text
        });
        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Some(current) = convert::parse_progress(&line) {
                    let progress = if plan.total_seconds > 0.0 {
                        (current / plan.total_seconds).clamp(0.0, 1.0)
                    } else {
                        -1.0
                    };
                    update_job(&state_for_thread, id, |j| {
                        j.progress = progress;
                        if progress < 0.0 {
                            j.message = "Convertendo…".into();
                        } else {
                            j.message = format!("Convertendo… {:.0}%", progress * 100.0);
                        }
                    });
                }
            }
        }
        let status = child.wait();
        let err_text = err_handle.join().unwrap_or_default();
        match status {
            Ok(st) if st.success() => update_job(&state_for_thread, id, |j| {
                j.status = "done".into();
                j.progress = 1.0;
                j.message = "Conversão concluída".into();
            }),
            Ok(st) => update_job(&state_for_thread, id, |j| {
                j.status = "error".into();
                j.message = format!(
                    "ffmpeg terminou com código {}: {}",
                    st.code().unwrap_or(-1),
                    err_text
                );
            }),
            Err(e) => update_job(&state_for_thread, id, |j| {
                j.status = "error".into();
                j.message = e.to_string();
            }),
        }
        let _ = job_for_thread;
    });
    Ok(json!({
        "ok": true,
        "jobId": id,
        "output": plan.output,
        "outputName": plan.output_name,
        "message": format!("Conversão iniciada: {label}"),
    }))
}

fn update_job<F: FnOnce(&mut Job)>(state: &Arc<AppState>, id: u64, f: F) {
    let mut jobs = state.jobs.lock().unwrap();
    if let Some(job) = jobs.iter_mut().find(|j| j.id == id) {
        f(job);
    }
}

async fn preview_capture(params: &Value) -> Result<Value, String> {
    let path = PathBuf::from(req_s(params, "path")?);
    let time = params.get("time").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let stamp = util::now_iso().replace(':', "-");
    let dir = {
        let pictures = util::home().join("Imagens");
        if pictures.is_dir() { pictures } else { util::home() }
    };
    let dest = dir.join(format!("wallpcore-captura-{stamp}.png"));
    let dest_clone = dest.clone();
    let saved = tokio::task::spawn_blocking(move || media::capture_frame(&path, time, &dest_clone))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({"path": saved.to_string_lossy(), "message": format!("Captura salva em {}", saved.display())}))
}

// ---------------------------------------------------------------------------
// Apps (.deb/.sh)
// ---------------------------------------------------------------------------

async fn apps_scan(params: &Value) -> Result<Value, String> {
    let root = PathBuf::from(req_s(params, "root")?);
    let candidates = tokio::task::spawn_blocking(move || {
        let mut files_found: Vec<String> = Vec::new();
        for item in walkdir::WalkDir::new(&root)
            .max_depth(5)
            .follow_links(false)
            .into_iter()
            .filter_entry(|e| {
                let name = e.file_name().to_string_lossy();
                !(e.depth() > 0 && name.starts_with('.'))
            })
            .flatten()
        {
            if !item.file_type().is_file() {
                continue;
            }
            let name = item.file_name().to_string_lossy().to_lowercase();
            if name.ends_with(".deb") || name.ends_with(".sh") {
                files_found.push(item.path().to_string_lossy().to_string());
            }
        }
        apps::scan_candidates(&files_found)
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(json!({"apps": candidates}))
}

async fn apps_installed() -> Result<Value, String> {
    let items = tokio::task::spawn_blocking(apps::scan_installed)
        .await
        .map_err(|e| e.to_string())?;
    Ok(json!({"apps": items}))
}

async fn apps_uninstall(params: &Value) -> Result<Value, String> {
    let kind = req_s(params, "kind")?;
    let package = s(params, "package").unwrap_or_default();
    let path = s(params, "path").unwrap_or_default();
    let message = tokio::task::spawn_blocking(move || apps::uninstall(&kind, &package, &path))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({"ok": true, "message": message}))
}

async fn apps_install(params: &Value) -> Result<Value, String> {
    let path = req_s(params, "path")?;
    let kind = if path.to_lowercase().ends_with(".deb") { "deb" } else { "sh" };
    let candidate = apps::AppCandidate {
        name: Path::new(&path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default(),
        path,
        package: String::new(),
        version: String::new(),
        kind: kind.to_string(),
        size: 0,
        installed: false,
        description: String::new(),
    };
    let output = tokio::task::spawn_blocking(move || apps::install(&candidate))
        .await
        .map_err(|e| e.to_string())??;
    Ok(json!({"ok": true, "message": "Instalação concluída", "output": output}))
}

// ---------------------------------------------------------------------------
// Wallpaper
// ---------------------------------------------------------------------------

fn validate_video_wallpaper(path: &str) -> Result<(), String> {
    let p = Path::new(path);
    if !p.is_file() {
        return Err("Arquivo de vídeo não encontrado".into());
    }
    if util::which("ffprobe").is_none() {
        return Ok(());
    }
    match media::probe(p) {
        Ok(info) if info.width > 0 && info.height > 0 && !info.codec.is_empty() => Ok(()),
        Ok(_) => Err(
            "Arquivo de vídeo incompatível ou ainda não convertido (sem faixa de vídeo válida). Converta para MP4 (H.264) ou WebM e tente novamente."
                .into(),
        ),
        Err(_) => Err(
            "Arquivo de vídeo incompatível ou ainda não convertido. Converta para MP4 (H.264) ou WebM e tente novamente."
                .into(),
        ),
    }
}

fn wallpaper_apply(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let path = req_s(params, "path")?;
    let kind = s(params, "kind").unwrap_or_else(|| {
        let name = Path::new(&path).file_name().unwrap_or_default().to_string_lossy();
        if files::category_for(&name, false) == "video" { "video".into() } else { "image".into() }
    });
    let scale = s(params, "scale").unwrap_or_else(|| state.settings.lock().unwrap().wallpaper_scale.clone());
    let hwdec = s(params, "hwdec").unwrap_or_else(|| state.settings.lock().unwrap().hwdec.clone());
    let monitors: Vec<i64> = params
        .get("monitors")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_i64()).collect())
        .unwrap_or_default();
    {
        let mut guard = state.settings.lock().unwrap();
        guard.wallpaper_scale = scale.clone();
        let _ = settings::save(&guard);
    }
    if kind == "video" {
        if let Err(message) = validate_video_wallpaper(&path) {
            return Ok(json!({"ok": false, "message": message}));
        }
        // Persiste o estado que a extensão lê ao iniciar o mpv.
        let (volume, muted) = wallpaper::read_audio();
        let guard = state.settings.lock().unwrap();
        let speed = guard.speed;
        drop(guard);
        wallpaper::write_extension_state(&scale, speed, &hwdec, &monitors);
        let result = wallpaper::apply_video(&path, &scale, &hwdec, &monitors);
        let _ = wallpaper::set_audio(volume, muted);
        Ok(result)
    } else {
        // Imagem: o GNOME não tem wallpaper por monitor; a imagem vale para a área de trabalho inteira.
        Ok(wallpaper::apply_image(&path, &scale))
    }
}

// ---------------------------------------------------------------------------
// Rede local P2P
// ---------------------------------------------------------------------------

fn network_status(state: &Arc<AppState>) -> Value {
    let settings = state.settings.lock().unwrap().clone();
    let discovery = state.discovery.lock().unwrap().clone();
    let listen_port = if settings.peer.port > 0 { settings.peer.port } else { state.port };
    json!({
        "id": discovery.id,
        "name": settings.peer.name,
        "port": listen_port,
        "appPort": state.port,
        "passwordRequired": !settings.peer.password.is_empty(),
        "allowWrite": settings.peer.allow_write,
        "discover": settings.peer.discover,
        "root": settings.peer_root,
        "ips": net::local_ipv4s(),
        "primaryIp": net::primary_local_ipv4(),
        "hostname": net::local_hostname(),
        "mdns": net::mdns_hostname(),
        "discoveryPort": net::DISCOVERY_PORT,
    })
}

fn network_peers(state: &Arc<AppState>) -> Result<Value, String> {
    let settings = state.settings.lock().unwrap().clone();
    let discovery = state.discovery.lock().unwrap().clone();
    let manual = state.manual_peers.lock().unwrap().clone();
    let mut peers = discovery.list(&settings.peer.paired, &manual);
    // Inclui na lista os pares manuais mesmo que a descoberta esteja desligada.
    peers.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(json!({"peers": peers, "discover": settings.peer.discover}))
}

fn network_set_config(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let mut patch = serde_json::Map::new();
    let mut peer_patch = serde_json::Map::new();
    if let Some(name) = s(params, "name") {
        peer_patch.insert("name".into(), json!(name));
    }
    if let Some(password) = s(params, "password") {
        peer_patch.insert("password".into(), json!(password));
    }
    if let Some(allow) = params.get("allowWrite").and_then(|v| v.as_bool()) {
        peer_patch.insert("allowWrite".into(), json!(allow));
    }
    if let Some(discover) = params.get("discover").and_then(|v| v.as_bool()) {
        peer_patch.insert("discover".into(), json!(discover));
    }
    if let Some(port) = params.get("listenPort").and_then(|v| v.as_u64()) {
        peer_patch.insert("port".into(), json!(port));
    }
    if !peer_patch.is_empty() {
        patch.insert("peer".into(), Value::Object(peer_patch));
    }
    if let Some(root) = s(params, "root") {
        patch.insert("peerRoot".into(), json!(root));
    }
    let mut guard = state.settings.lock().unwrap();
    settings::apply_patch(&mut guard, &Value::Object(patch))?;
    settings::save(&guard)?;
    let updated = guard.clone();
    drop(guard);
    sync_discovery(state, &updated);
    Ok(network_status(state))
}

/// Retorna true quando host:port aponta para esta própria instância
/// (loopback/IP local + mesma porta do bridge). Nunca parear consigo mesmo.
fn is_self_target(state: &Arc<AppState>, host: &str, port: u16) -> bool {
    let h = host.trim().trim_start_matches('[').trim_end_matches(']').to_lowercase();
    if port != state.port {
        return false;
    }
    if h == "localhost" || h == "::1" || h == "0.0.0.0" || h.starts_with("127.") {
        return true;
    }
    net::local_ipv4s().iter().any(|ip| ip == &h)
}

async fn network_pair(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let host = req_s(params, "host")?;
    let port = u64_of(params, "port", 0);
    let port = if port > 0 { port as u16 } else { state.port };
    if is_self_target(state, &host, port) {
        return Err("não é possível parear com esta própria instância".into());
    }
    let password = s(params, "password").filter(|p| !p.is_empty());
    let host_c = host.clone();
    let pass_c = password.clone();
    let info = tokio::task::spawn_blocking(move || net::peer_info(&host_c, port, pass_c.as_deref()))
        .await
        .map_err(|e| e.to_string())??;
    let own_id = state.discovery.lock().unwrap().id.clone();
    let id = info
        .get("id")
        .and_then(|v| v.as_str())
        .map(|v| v.to_string())
        .unwrap_or_else(|| format!("manual:{host}:{port}"));
    if id == own_id {
        return Err("não é possível parear com esta própria instância".into());
    }
    let name = info
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("Par")
        .to_string();
    let mut guard = state.settings.lock().unwrap();
    if !guard.peer.paired.contains(&id) {
        guard.peer.paired.push(id.clone());
    }
    settings::save(&guard)?;
    drop(guard);
    if let Some(pass) = password {
        // Guarda a senha pelo host e pelo id (facilita quando o IP muda).
        let mut map = state.peer_passwords.lock().unwrap();
        map.insert(host.clone(), pass.clone());
        map.insert(id.clone(), pass);
    }
    Ok(json!({
        "ok": true,
        "peer": {
            "id": id,
            "name": name,
            "host": host,
            "port": port,
            "allowWrite": info.get("allowWrite").and_then(|v| v.as_bool()).unwrap_or(false),
            "paired": true,
        },
        "message": format!("Pareado com {name}"),
    }))
}

fn network_forget(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let id = s(params, "id").unwrap_or_default();
    let host = s(params, "host").unwrap_or_default();
    {
        let mut guard = state.settings.lock().unwrap();
        guard.peer.paired.retain(|p| p != &id);
        settings::save(&guard)?;
    }
    state.manual_peers.lock().unwrap().retain(|p| p.id != id && p.host != host);
    if !host.is_empty() {
        state.peer_passwords.lock().unwrap().remove(&host);
    }
    state.peer_passwords.lock().unwrap().remove(&id);
    Ok(json!({"ok": true, "message": "Pareamento removido"}))
}

fn network_add_manual(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let host = req_s(params, "host")?;
    let port = u64_of(params, "port", 0);
    let port = if port > 0 { port as u16 } else { state.port };
    if is_self_target(state, &host, port) {
        return Err("não é possível adicionar esta própria instância".into());
    }
    let name = s(params, "name").unwrap_or_else(|| format!("Par {host}"));
    let id = s(params, "id").unwrap_or_else(|| format!("manual:{host}:{port}"));
    {
        let mut manual = state.manual_peers.lock().unwrap();
        manual.retain(|p| p.id != id && p.host != host);
        manual.push(Peer {
            id: id.clone(),
            name,
            host: host.clone(),
            port,
            version: String::new(),
            password_required: false,
            allow_write: false,
            last_seen: util::now_secs(),
            same_device: false,
            paired: state.settings.lock().unwrap().peer.paired.contains(&id),
        });
    }
    Ok(json!({"ok": true, "message": format!("Par {host}:{port} adicionado manualmente")}))
}

fn peer_password(state: &Arc<AppState>, params: &Value, host: &str, id: &str) -> Option<String> {
    if let Some(pass) = s(params, "password").filter(|p| !p.is_empty()) {
        return Some(pass);
    }
    let map = state.peer_passwords.lock().unwrap();
    map.get(host).cloned().or_else(|| map.get(id).cloned()).filter(|p| !p.is_empty())
}

fn peer_target(params: &Value, state: &Arc<AppState>) -> Result<(String, u16), String> {
    let host = req_s(params, "host")?;
    let port = u64_of(params, "port", 0);
    let port = if port > 0 { port as u16 } else { state.port };
    Ok((host, port))
}

async fn network_browse(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let (host, port) = peer_target(params, state)?;
    let id = s(params, "id").unwrap_or_default();
    let pass = peer_password(state, params, &host, &id);
    let path = s(params, "path").filter(|p| !p.is_empty()).unwrap_or_default();
    let listing = tokio::task::spawn_blocking(move || {
        net::peer_list(&host, port, pass.as_deref(), &path)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(listing)
}

async fn network_download(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let (host, port) = peer_target(params, state)?;
    let remote = req_s(params, "path")?;
    let dest_dir = PathBuf::from(req_s(params, "destDir")?);
    let id = s(params, "id").unwrap_or_default();
    let pass = peer_password(state, params, &host, &id);
    let name = Path::new(&remote)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "arquivo".into());
    let (stem, ext) = util::split_name(&name);
    let dest = util::unique_path(&dest_dir, &stem, &ext);
    let dest_clone = dest.clone();
    let bytes = tokio::task::spawn_blocking(move || {
        net::peer_download(&host, port, pass.as_deref(), &remote, &dest_clone)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(json!({"path": dest.to_string_lossy(), "size": bytes, "message": format!("Baixado: {name}")}))
}

async fn network_upload(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let (host, port) = peer_target(params, state)?;
    let files = paths_of(params, "files");
    if files.is_empty() {
        return Err("nenhum arquivo selecionado".into());
    }
    let id = s(params, "id").unwrap_or_default();
    let pass = peer_password(state, params, &host, &id);
    let remote_dir = s(params, "remoteDir").unwrap_or_default();
    let remote_dir = if remote_dir.trim().is_empty() {
        net::peer_info(&host, port, pass.as_deref())
            .ok()
            .and_then(|v| v.get("root").and_then(|r| r.as_str()).map(|r| r.to_string()))
            .unwrap_or_default()
    } else {
        remote_dir
    };
    let results = tokio::task::spawn_blocking(move || -> Result<(usize, Vec<String>), String> {
        let mut ok = 0usize;
        let mut errors = Vec::new();
        for file in files {
            let name = file
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            let remote = format!("{}/{}", remote_dir.trim_end_matches('/'), name);
            match net::peer_upload(&host, port, pass.as_deref(), &file, &remote) {
                Ok(_) => ok += 1,
                Err(e) => errors.push(format!("{name}: {e}")),
            }
        }
        Ok((ok, errors))
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(json!({
        "ok": results.1.is_empty(),
        "uploaded": results.0,
        "errors": results.1,
        "message": format!("{} arquivo(s) enviado(s){}", results.0, if results.1.is_empty() { String::new() } else { format!(", {} falha(s)", results.1.len()) }),
    }))
}

async fn network_sync(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let (host, port) = peer_target(params, state)?;
    let remote = s(params, "remotePath").unwrap_or_default();
    let dest_dir = PathBuf::from(req_s(params, "destDir")?);
    let id = s(params, "id").unwrap_or_default();
    let pass = peer_password(state, params, &host, &id);
    let max_files = u64_of(params, "maxFiles", 2000) as usize;
    let result = tokio::task::spawn_blocking(move || {
        net::sync_pull(&host, port, pass.as_deref(), &remote, &dest_dir, max_files)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(result)
}

async fn network_mkdir(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let (host, port) = peer_target(params, state)?;
    let raw = req_s(params, "path")?;
    let id = s(params, "id").unwrap_or_default();
    let pass = peer_password(state, params, &host, &id);
    let path = if raw.starts_with('/') {
        raw
    } else {
        let root = net::peer_info(&host, port, pass.as_deref())
            .ok()
            .and_then(|v| v.get("root").and_then(|r| r.as_str()).map(|r| r.to_string()))
            .unwrap_or_default();
        if root.is_empty() {
            return Err("não foi possível descobrir a raiz compartilhada do par".into());
        }
        format!("{}/{}", root.trim_end_matches('/'), raw)
    };
    tokio::task::spawn_blocking(move || net::peer_mkdir(&host, port, pass.as_deref(), &path))
        .await
        .map_err(|e| e.to_string())?
}

async fn network_delete(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let (host, port) = peer_target(params, state)?;
    let path = req_s(params, "path")?;
    let id = s(params, "id").unwrap_or_default();
    let pass = peer_password(state, params, &host, &id);
    tokio::task::spawn_blocking(move || net::peer_delete(&host, port, pass.as_deref(), &path))
        .await
        .map_err(|e| e.to_string())?
}

async fn network_rename(state: &Arc<AppState>, params: &Value) -> Result<Value, String> {
    let (host, port) = peer_target(params, state)?;
    let path = req_s(params, "path")?;
    let name = req_s(params, "name")?;
    let id = s(params, "id").unwrap_or_default();
    let pass = peer_password(state, params, &host, &id);
    tokio::task::spawn_blocking(move || net::peer_rename(&host, port, pass.as_deref(), &path, &name))
        .await
        .map_err(|e| e.to_string())?
}
