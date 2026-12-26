use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

use wpcore_core::{files, gnome, media, net, util};

use crate::state::AppState;
use crate::rpc;

pub const INDEX_HTML: &str = include_str!("../ui/index.html");
pub const STYLES_CSS: &str = include_str!("../ui/styles.css");
pub const APP_JS: &str = include_str!("../ui/app.js");
pub const ICONS_JS: &str = include_str!("../ui/icons.js");
pub const LOGO_SVG: &str = include_str!("../ui/logo.svg");
pub const LOGO_PNG: &[u8] = include_bytes!("../ui/logo.png");
pub const ICON_PNG: &[u8] = include_bytes!("../icons/icon.png");

pub fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/", get(index))
        .route("/index.html", get(index))
        .route("/styles.css", get(styles))
        .route("/app.js", get(app_js))
        .route("/icons.js", get(icons_js))
        .route("/logo.svg", get(logo))
        .route("/logo.png", get(logo_png))
        .route("/icon.png", get(icon))
        .route("/rpc", post(rpc_handler))
        .route("/file", get(file_handler))
        .route("/thumb", get(thumb_handler))
        .route("/theme-icon", get(theme_icon_handler))
        .route("/peer/info", get(peer_info))
        .route("/peer/list", get(peer_list))
        .route("/peer/download", get(peer_download))
        .route("/peer/upload", post(peer_upload))
        .route("/peer/mkdir", post(peer_mkdir))
        .route("/peer/delete", post(peer_delete))
        .route("/peer/rename", post(peer_rename))
        .with_state(state)
}

// ---------------------------------------------------------------------------
// Assets embutidos no binário
// ---------------------------------------------------------------------------

fn text_response(content_type: &'static str, body: &'static str) -> Response {
    (
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "no-store"),
        ],
        body,
    )
        .into_response()
}

async fn index() -> Response {
    text_response("text/html; charset=utf-8", INDEX_HTML)
}
async fn styles() -> Response {
    text_response("text/css; charset=utf-8", STYLES_CSS)
}
async fn app_js() -> Response {
    text_response("application/javascript; charset=utf-8", APP_JS)
}
async fn icons_js() -> Response {
    text_response("application/javascript; charset=utf-8", ICONS_JS)
}
async fn logo() -> Response {
    text_response("image/svg+xml", LOGO_SVG)
}
async fn logo_png() -> Response {
    (
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        LOGO_PNG,
    )
        .into_response()
}
async fn icon() -> Response {
    (
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        ICON_PNG,
    )
        .into_response()
}

// ---------------------------------------------------------------------------
// Autenticação local (token aleatório por execução)
// ---------------------------------------------------------------------------

fn authorized(state: &AppState, headers: &HeaderMap, query: &HashMap<String, String>) -> bool {
    if let Some(value) = headers.get("x-wpcore-token").and_then(|v| v.to_str().ok()) {
        if value == state.token {
            return true;
        }
    }
    query
        .get("token")
        .map(|t| t == &state.token)
        .unwrap_or(false)
}

fn unauthorized() -> Response {
    (StatusCode::UNAUTHORIZED, Json(json!({"ok": false, "error": "token inválido"}))).into_response()
}

// ---------------------------------------------------------------------------
// RPC
// ---------------------------------------------------------------------------

async fn rpc_handler(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !authorized(&state, &headers, &query) {
        return unauthorized();
    }
    let request: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            return Json(json!({"ok": false, "error": format!("JSON inválido: {e}")})).into_response()
        }
    };
    let method = request.get("method").and_then(|m| m.as_str()).unwrap_or("").to_string();
    let params = request.get("params").cloned().unwrap_or(Value::Null);
    match rpc::dispatch(state, &method, params).await {
        Ok(data) => Json(json!({"ok": true, "data": data})).into_response(),
        Err(error) => Json(json!({"ok": false, "error": error})).into_response(),
    }
}

// ---------------------------------------------------------------------------
// Streaming de arquivos (prévia de vídeo/áudio/imagem) com Range
// ---------------------------------------------------------------------------

async fn file_handler(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if !authorized(&state, &headers, &query) {
        return unauthorized();
    }
    let Some(path) = query.get("path").cloned() else {
        return (StatusCode::BAD_REQUEST, "path ausente").into_response();
    };
    let path_buf = PathBuf::from(&path);
    let Ok(meta) = tokio::fs::metadata(&path_buf).await else {
        return (StatusCode::NOT_FOUND, "arquivo não encontrado").into_response();
    };
    if meta.is_dir() {
        return (StatusCode::BAD_REQUEST, "é um diretório").into_response();
    }
    let total = meta.len();
    let name = path_buf
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let (_, ext) = util::split_name(&name);
    let mime = files::mime_for(&ext, false);

    let mut start = 0u64;
    let mut end = total.saturating_sub(1);
    let mut partial = false;
    if let Some(range) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some(spec) = range.strip_prefix("bytes=") {
            let first = spec.split(',').next().unwrap_or("");
            if let Some((a, b)) = first.split_once('-') {
                partial = true;
                if a.is_empty() {
                    // sufixo: últimos N bytes
                    let n: u64 = b.trim().parse().unwrap_or(0);
                    start = total.saturating_sub(n);
                    end = total.saturating_sub(1);
                } else {
                    start = a.trim().parse().unwrap_or(0);
                    end = if b.trim().is_empty() {
                        total.saturating_sub(1)
                    } else {
                        b.trim().parse().unwrap_or(total.saturating_sub(1)).min(total.saturating_sub(1))
                    };
                }
            }
        }
    }
    if total == 0 {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .body(axum::body::Body::empty())
            .unwrap();
    }
    if start > end || start >= total {
        return Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{total}"))
            .body(axum::body::Body::empty())
            .unwrap();
    }
    // Lê no máximo 8 MiB por requisição (o player pede o restante via Range).
    const MAX_CHUNK: u64 = 8 * 1024 * 1024;
    let read_end = end.min(start + MAX_CHUNK - 1);
    let len = read_end - start + 1;

    let Ok(mut file) = tokio::fs::File::open(&path_buf).await else {
        return (StatusCode::NOT_FOUND, "arquivo não encontrado").into_response();
    };
    if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, "falha de leitura").into_response();
    }
    let mut buffer = vec![0u8; len as usize];
    if let Err(err) = file.read_exact(&mut buffer).await {
        return (StatusCode::INTERNAL_SERVER_ERROR, format!("falha de leitura: {err}")).into_response();
    }
    let status = if partial { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK };
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, len.to_string())
        .header(header::CACHE_CONTROL, "no-store");
    if partial {
        builder = builder.header(
            header::CONTENT_RANGE,
            format!("bytes {start}-{read_end}/{total}"),
        );
    }
    builder.body(axum::body::Body::from(buffer)).unwrap()
}

async fn thumb_handler(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if !authorized(&state, &headers, &query) {
        return unauthorized();
    }
    let Some(path) = query.get("path").cloned() else {
        return (StatusCode::BAD_REQUEST, "path ausente").into_response();
    };
    let size: u32 = query
        .get("size")
        .and_then(|s| s.parse().ok())
        .unwrap_or(320)
        .clamp(64, 1024);
    let path_buf = PathBuf::from(&path);
    let lower = path.to_lowercase();
    if lower.ends_with(".svg") {
        return match tokio::fs::read(&path_buf).await {
            Ok(bytes) => (
                [
                    (header::CONTENT_TYPE, "image/svg+xml"),
                    (header::CACHE_CONTROL, "no-store"),
                ],
                bytes,
            )
                .into_response(),
            Err(_) => (StatusCode::NOT_FOUND, "miniatura indisponível").into_response(),
        };
    }
    // 1) Miniaturas do GNOME (cache freedesktop + thumbnailers do sistema) para
    //    qualquer formato suportado (imagens, vídeos, áudio, PDF, fontes, HQ…).
    // 2) Fallback ffmpeg para imagens/vídeos quando o thumbnailer do GNOME falhar.
    let result = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, &'static str), String> {
        if let Some(thumb) = media::gnome_thumbnail(&path_buf, size) {
            if let Ok(bytes) = std::fs::read(&thumb) {
                if !bytes.is_empty() {
                    return Ok((bytes, "image/png"));
                }
            }
        }
        let name = path_buf
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let category = files::category_for(&name, false);
        if category != "image" && category != "video" {
            return Err("sem miniatura para este formato".into());
        }
        let thumb = media::thumbnail(&path_buf, size)?;
        let bytes = std::fs::read(&thumb).map_err(|e| e.to_string())?;
        let mime = if thumb
            .extension()
            .map(|e| e.eq_ignore_ascii_case("png"))
            .unwrap_or(false)
        {
            "image/png"
        } else {
            "image/jpeg"
        };
        Ok((bytes, mime))
    })
    .await;
    match result {
        Ok(Ok((bytes, mime))) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, "no-store"),
            ],
            bytes,
        )
            .into_response(),
        _ => (StatusCode::NOT_FOUND, "miniatura indisponível").into_response(),
    }
}

// ---------------------------------------------------------------------------
// Ícones do tema do GNOME (reaproveita o tema instalado; sem embutir SVGs)
// ---------------------------------------------------------------------------

async fn theme_icon_handler(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if !authorized(&state, &headers, &query) {
        return unauthorized();
    }
    let Some(name) = query.get("name").cloned() else {
        return (StatusCode::BAD_REQUEST, "name ausente").into_response();
    };
    let size: u32 = query
        .get("size")
        .and_then(|s| s.parse().ok())
        .unwrap_or(48)
        .clamp(8, 512);
    let result = tokio::task::spawn_blocking(move || -> Option<(Vec<u8>, &'static str)> {
        let path = gnome::find_icon(&name, size)?;
        let mime = match path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .as_deref()
        {
            Some("svg") => "image/svg+xml",
            Some("png") => "image/png",
            _ => return None,
        };
        let bytes = std::fs::read(&path).ok()?;
        if bytes.is_empty() {
            None
        } else {
            Some((bytes, mime))
        }
    })
    .await
    .unwrap_or(None);
    match result {
        Some((bytes, mime)) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, "private, max-age=3600"),
            ],
            bytes,
        )
            .into_response(),
        None => (StatusCode::NOT_FOUND, "ícone não encontrado").into_response(),
    }
}

// ---------------------------------------------------------------------------
// Rotas de par (P2P) — atendidas por todas as instâncias
// ---------------------------------------------------------------------------

fn peer_check_auth(state: &AppState, headers: &HeaderMap) -> Result<(), Response> {
    let settings = state.settings.lock().unwrap();
    let pass = settings.peer.password.clone();
    if pass.is_empty() {
        return Ok(());
    }
    let given = headers
        .get("x-wpcore-pass")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if given == pass {
        Ok(())
    } else {
        Err((StatusCode::UNAUTHORIZED, "senha incorreta").into_response())
    }
}

fn peer_write_check(state: &AppState) -> Result<(), Response> {
    if state.settings.lock().unwrap().peer.allow_write {
        Ok(())
    } else {
        Err((StatusCode::FORBIDDEN, "este par não permite escrita").into_response())
    }
}

fn peer_root(state: &AppState) -> PathBuf {
    PathBuf::from(state.settings.lock().unwrap().peer_root.clone())
}

/// Resolve um caminho remoto garantindo que ele fica dentro da pasta compartilhada.
/// Caminhos relativos são resolvidos a partir da raiz compartilhada; symlinks e
/// `..` que escapem da raiz são rejeitados.
fn safe_peer_path(root: &Path, raw: &str) -> Result<PathBuf, String> {
    let root = root
        .canonicalize()
        .map_err(|e| format!("pasta compartilhada inválida: {e}"))?;
    let raw_path = PathBuf::from(raw);
    let candidate = if raw_path.is_absolute() {
        raw_path
    } else {
        root.join(&raw_path)
    };
    let mut clean = PathBuf::new();
    for comp in candidate.components() {
        match comp {
            Component::ParentDir => return Err("caminho não permitido".into()),
            Component::CurDir => {}
            other => clean.push(other.as_os_str()),
        }
    }
    if !clean.is_absolute() {
        return Err("caminho fora da pasta compartilhada".into());
    }
    // Ancestral existente mais próximo (para caminhos novos, valida a base).
    let mut existing: &Path = clean.as_path();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    while !existing.exists() {
        match (existing.parent(), existing.file_name()) {
            (Some(parent), Some(name)) => {
                tail.push(name.to_os_string());
                existing = parent;
            }
            _ => return Err("caminho fora da pasta compartilhada".into()),
        }
    }
    let canon = existing.canonicalize().map_err(|e| e.to_string())?;
    if canon != root && !canon.starts_with(&root) {
        return Err("caminho fora da pasta compartilhada".into());
    }
    let mut full = canon;
    for part in tail.into_iter().rev() {
        full.push(part);
    }
    Ok(full)
}

async fn peer_info(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = peer_check_auth(&state, &headers) {
        return resp;
    }
    let settings = state.settings.lock().unwrap();
    let discovery = state.discovery.lock().unwrap();
    Json(json!({
        "ok": true,
        "id": discovery.id,
        "name": settings.peer.name,
        "version": wpcore_core::APP_VERSION,
        "allowWrite": settings.peer.allow_write,
        "authRequired": !settings.peer.password.is_empty(),
        "root": settings.peer_root,
    }))
    .into_response()
}

async fn peer_list(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = peer_check_auth(&state, &headers) {
        return resp;
    }
    let root = peer_root(&state);
    let raw = query
        .get("path")
        .cloned()
        .filter(|p| !p.is_empty())
        .unwrap_or_else(|| root.to_string_lossy().to_string());
    let path = match safe_peer_path(&root, &raw) {
        Ok(p) => p,
        Err(e) => return (StatusCode::FORBIDDEN, e).into_response(),
    };
    let show_hidden = query.get("hidden").map(|v| v == "1").unwrap_or(false);
    let result = tokio::task::spawn_blocking(move || files::list_dir(&path, show_hidden)).await;
    match result {
        Ok(Ok(listing)) => {
            let entries: Vec<Value> = listing
                .entries
                .into_iter()
                .map(|e| serde_json::to_value(e).unwrap_or(Value::Null))
                .collect();
            Json(json!({"ok": true, "path": listing.path, "parent": listing.parent, "entries": entries}))
                .into_response()
        }
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

async fn peer_download(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = peer_check_auth(&state, &headers) {
        return resp;
    }
    let Some(raw) = query.get("path").cloned() else {
        return (StatusCode::BAD_REQUEST, "path ausente").into_response();
    };
    let root = peer_root(&state);
    let path = match safe_peer_path(&root, &raw) {
        Ok(p) => p,
        Err(e) => return (StatusCode::FORBIDDEN, e).into_response(),
    };
    if path.is_dir() {
        return (StatusCode::BAD_REQUEST, "é um diretório").into_response();
    }
    match tokio::fs::read(&path).await {
        Ok(bytes) => {
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            let (_, ext) = util::split_name(&name);
            let mut response = bytes.into_response();
            if let Ok(value) = files::mime_for(&ext, false).parse() {
                response.headers_mut().insert(header::CONTENT_TYPE, value);
            }
            response.headers_mut().insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
            response
        }
        Err(e) => (StatusCode::NOT_FOUND, format!("arquivo indisponível: {e}")).into_response(),
    }
}

async fn peer_upload(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(resp) = peer_check_auth(&state, &headers) {
        return resp;
    }
    if let Err(resp) = peer_write_check(&state) {
        return resp;
    }
    let Some(raw) = query.get("path").cloned() else {
        return (StatusCode::BAD_REQUEST, "path ausente").into_response();
    };
    let root = peer_root(&state);
    let path = match safe_peer_path(&root, &raw) {
        Ok(p) => p,
        Err(e) => return (StatusCode::FORBIDDEN, e).into_response(),
    };
    if let Some(parent) = path.parent() {
        if let Err(e) = tokio::fs::create_dir_all(parent).await {
            return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
        }
    }
    match tokio::fs::write(&path, &body).await {
        Ok(_) => Json(json!({"ok": true, "path": path.to_string_lossy(), "size": body.len()})).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

async fn peer_mkdir(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = peer_check_auth(&state, &headers) {
        return resp;
    }
    if let Err(resp) = peer_write_check(&state) {
        return resp;
    }
    let Some(raw) = query.get("path").cloned() else {
        return (StatusCode::BAD_REQUEST, "path ausente").into_response();
    };
    let root = peer_root(&state);
    let path = match safe_peer_path(&root, &raw) {
        Ok(p) => p,
        Err(e) => return (StatusCode::FORBIDDEN, e).into_response(),
    };
    match tokio::fs::create_dir_all(&path).await {
        Ok(_) => Json(json!({"ok": true, "path": path.to_string_lossy()})).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

async fn peer_delete(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = peer_check_auth(&state, &headers) {
        return resp;
    }
    if let Err(resp) = peer_write_check(&state) {
        return resp;
    }
    let Some(raw) = query.get("path").cloned() else {
        return (StatusCode::BAD_REQUEST, "path ausente").into_response();
    };
    let root = peer_root(&state);
    let root_canon = root.canonicalize().unwrap_or(root.clone());
    let path = match safe_peer_path(&root, &raw) {
        Ok(p) => p,
        Err(e) => return (StatusCode::FORBIDDEN, e).into_response(),
    };
    if path == root_canon {
        return (StatusCode::FORBIDDEN, "não é permitido apagar a pasta compartilhada").into_response();
    }
    let result = tokio::task::spawn_blocking(move || files::remove_path(&path)).await;
    match result {
        Ok(Ok(_)) => Json(json!({"ok": true})).into_response(),
        Ok(Err(e)) => (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

async fn peer_rename(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if let Err(resp) = peer_check_auth(&state, &headers) {
        return resp;
    }
    if let Err(resp) = peer_write_check(&state) {
        return resp;
    }
    let (Some(raw), Some(name)) = (query.get("path").cloned(), query.get("name").cloned()) else {
        return (StatusCode::BAD_REQUEST, "path/name ausentes").into_response();
    };
    let root = peer_root(&state);
    let path = match safe_peer_path(&root, &raw) {
        Ok(p) => p,
        Err(e) => return (StatusCode::FORBIDDEN, e).into_response(),
    };
    let result = tokio::task::spawn_blocking(move || files::rename_path(&path, &name)).await;
    match result {
        Ok(Ok(new_path)) => Json(json!({"ok": true, "path": new_path.to_string_lossy()})).into_response(),
        Ok(Err(e)) => (StatusCode::BAD_REQUEST, e).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// Usado pelas rotas para montar respostas de erro de forma consistente.
#[allow(dead_code)]
pub fn peer_error(message: &str) -> Response {
    (StatusCode::BAD_REQUEST, message.to_string()).into_response()
}

#[allow(dead_code)]
fn _unused_keep_imports() {
    let _ = net::DISCOVERY_PORT;
}
