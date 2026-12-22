use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::util;

pub const IMAGE_EXTS: &[&str] = &[
    "jpg", "jpeg", "png", "gif", "webp", "avif", "bmp", "svg", "tif", "tiff", "heic", "heif",
    "ico", "jxl",
];
pub const VIDEO_EXTS: &[&str] = &[
    "mp4", "mkv", "webm", "avi", "mov", "m4v", "flv", "wmv", "mpg", "mpeg", "m2ts", "3gp", "ogv",
];
pub const AUDIO_EXTS: &[&str] = &[
    "mp3", "aac", "flac", "wav", "ogg", "opus", "m4a", "wma", "aiff", "aif", "alac", "mid",
];
pub const DOC_EXTS: &[&str] = &[
    "pdf", "doc", "docx", "odt", "txt", "md", "rtf", "xls", "xlsx", "ods", "ppt", "pptx", "odp",
    "csv", "epub", "html", "htm", "json", "xml", "log",
];
pub const APP_EXTS: &[&str] = &["deb", "sh", "appimage", "apk", "rpm", "flatpak"];

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub ext: String,
    pub category: String,
    pub size: u64,
    pub modified: u64,
    pub hidden: bool,
    pub symlink: bool,
    pub children: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirListing {
    pub path: String,
    pub parent: Option<String>,
    pub entries: Vec<Entry>,
    pub total: u64,
}

pub fn category_for(name: &str, is_dir: bool) -> &'static str {
    if is_dir {
        return "folder";
    }
    let (_, ext) = util::split_name(name);
    if IMAGE_EXTS.contains(&ext.as_str()) {
        "image"
    } else if VIDEO_EXTS.contains(&ext.as_str()) {
        "video"
    } else if AUDIO_EXTS.contains(&ext.as_str()) {
        "audio"
    } else if DOC_EXTS.contains(&ext.as_str()) {
        "document"
    } else if APP_EXTS.contains(&ext.as_str()) {
        "app"
    } else {
        "other"
    }
}

pub fn entry_for(path: &Path) -> Option<Entry> {
    let meta = fs::symlink_metadata(path).ok()?;
    let symlink = meta.file_type().is_symlink();
    let resolved = if symlink { fs::metadata(path).ok() } else { None };
    let is_dir = meta.is_dir() || resolved.as_ref().map(|m| m.is_dir()).unwrap_or(false);
    let size = if is_dir {
        0
    } else {
        resolved.as_ref().unwrap_or(&meta).len()
    };
    let name = path.file_name()?.to_string_lossy().to_string();
    let (_, ext) = util::split_name(&name);
    Some(Entry {
        hidden: name.starts_with('.'),
        category: category_for(&name, is_dir).to_string(),
        name,
        path: path.to_string_lossy().to_string(),
        is_dir,
        ext,
        size,
        modified: util::mtime_secs(path),
        symlink,
        children: 0,
    })
}

pub fn list_dir(path: &Path, show_hidden: bool) -> Result<DirListing, String> {
    if !path.is_dir() {
        return Err(format!("diretório inválido: {}", path.display()));
    }
    let read = fs::read_dir(path).map_err(|e| format!("sem permissão para ler {}: {e}", path.display()))?;
    let mut entries = Vec::new();
    for item in read.flatten() {
        let p = item.path();
        let Some(mut entry) = entry_for(&p) else { continue };
        if entry.hidden && !show_hidden {
            continue;
        }
        if entry.is_dir {
            entry.children = fs::read_dir(&p).map(|r| r.flatten().count() as u64).unwrap_or(0);
        }
        entries.push(entry);
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    let total = entries.len() as u64;
    let parent = path
        .parent()
        .filter(|p| p != &path)
        .map(|p| p.to_string_lossy().to_string());
    Ok(DirListing {
        path: path.to_string_lossy().to_string(),
        parent,
        entries,
        total,
    })
}

/// Conta arquivos por categoria em uma árvore (para as abas Imagens/Vídeos/…).
pub fn category_counts(root: &Path) -> HashMap<String, u64> {
    let mut counts = HashMap::new();
    counts.insert("image".to_string(), 0);
    counts.insert("video".to_string(), 0);
    counts.insert("audio".to_string(), 0);
    counts.insert("document".to_string(), 0);
    counts.insert("app".to_string(), 0);
    counts.insert("folder".to_string(), 0);
    counts.insert("other".to_string(), 0);

    let mut seen = 0u64;
    for item in WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !(e.depth() > 0 && name.starts_with('.'))
        })
        .flatten()
    {
        seen += 1;
        if seen > 250_000 {
            break;
        }
        if item.depth() == 0 {
            continue;
        }
        let is_dir = item.file_type().is_dir();
        let cat = category_for(&item.file_name().to_string_lossy(), is_dir);
        if cat == "other" {
            continue;
        }
        *counts.entry(cat.to_string()).or_insert(0) += 1;
    }
    counts
}

pub fn search(
    root: &Path,
    query: &str,
    category: Option<&str>,
    limit: usize,
) -> Vec<Entry> {
    let needle = query.to_lowercase();
    let mut out = Vec::new();
    for item in WalkDir::new(root)
        .follow_links(false)
        .max_depth(12)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !(e.depth() > 0 && name.starts_with('.'))
        })
        .flatten()
    {
        if out.len() >= limit {
            break;
        }
        if item.depth() == 0 {
            continue;
        }
        let name = item.file_name().to_string_lossy().to_string();
        if !needle.is_empty() && !name.to_lowercase().contains(&needle) {
            continue;
        }
        let is_dir = item.file_type().is_dir();
        let cat = category_for(&name, is_dir);
        if let Some(wanted) = category {
            let matches = match wanted {
                "images" => cat == "image",
                "videos" => cat == "video",
                "audio" => cat == "audio",
                "documents" => cat == "document",
                "apps" => cat == "app",
                _ => true,
            };
            if !matches {
                continue;
            }
        }
        if let Some(entry) = entry_for(item.path()) {
            out.push(entry);
        }
    }
    out
}

/// Lista os itens de uma categoria dentro de uma árvore (abas).
pub fn list_category(root: &Path, category: &str, limit: usize) -> Vec<Entry> {
    let mut out = Vec::new();
    for item in WalkDir::new(root)
        .follow_links(false)
        .max_depth(8)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !(e.depth() > 0 && name.starts_with('.'))
        })
        .flatten()
    {
        if out.len() >= limit {
            break;
        }
        if item.depth() == 0 {
            continue;
        }
        let name = item.file_name().to_string_lossy().to_string();
        let is_dir = item.file_type().is_dir();
        if category_for(&name, is_dir) != category {
            continue;
        }
        if let Some(entry) = entry_for(item.path()) {
            out.push(entry);
        }
    }
    out
}

pub fn copy_path(src: &Path, dst: &Path) -> Result<(), String> {
    copy_path_with_progress(src, dst, &mut |_| {})
}

/// Copia um arquivo em blocos, informando o progresso em bytes (para a barra de progresso da UI).
pub fn copy_file_with_progress<F: FnMut(u64)>(
    src: &Path,
    dst: &Path,
    on_chunk: &mut F,
) -> Result<(), String> {
    use std::io::{Read, Write};
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let meta = fs::metadata(src).map_err(|e| e.to_string())?;
    let mut reader = fs::File::open(src).map_err(|e| e.to_string())?;
    let mut writer = fs::File::create(dst).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 512 * 1024];
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        writer.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        on_chunk(n as u64);
    }
    writer.flush().map_err(|e| e.to_string())?;
    let _ = fs::set_permissions(dst, meta.permissions());
    Ok(())
}

/// Como `copy_path`, mas chama `on_chunk` conforme os bytes são copiados.
pub fn copy_path_with_progress<F: FnMut(u64)>(
    src: &Path,
    dst: &Path,
    on_chunk: &mut F,
) -> Result<(), String> {
    let meta = fs::symlink_metadata(src).map_err(|e| format!("{}: {e}", src.display()))?;
    if meta.is_dir() {
        fs::create_dir_all(dst).map_err(|e| e.to_string())?;
        for item in fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
            copy_path_with_progress(&item.path(), &dst.join(item.file_name()), on_chunk)?;
        }
        Ok(())
    } else if meta.file_type().is_symlink() {
        let target = fs::read_link(src).map_err(|e| e.to_string())?;
        if let Some(parent) = dst.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, dst).map_err(|e| e.to_string())?;
        #[cfg(not(unix))]
        {
            let _ = target;
            fs::copy(src, dst).map_err(|e| e.to_string())?;
        }
        Ok(())
    } else {
        copy_file_with_progress(src, dst, on_chunk)
    }
}

/// Soma (bytes, itens) de um caminho, sem seguir links simbólicos.
pub fn measure_path(path: &Path) -> (u64, u64) {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return (0, 0);
    };
    if meta.file_type().is_symlink() {
        return (0, 1);
    }
    if meta.is_dir() {
        let mut bytes = 0u64;
        let mut items = 1u64;
        if let Ok(read) = fs::read_dir(path) {
            for item in read.flatten() {
                let (b, i) = measure_path(&item.path());
                bytes += b;
                items += i;
            }
        }
        return (bytes, items);
    }
    (meta.len(), 1)
}

pub fn measure_paths(paths: &[PathBuf]) -> (u64, u64) {
    let mut bytes = 0u64;
    let mut items = 0u64;
    for path in paths {
        let (b, i) = measure_path(path);
        bytes += b;
        items += i;
    }
    (bytes, items)
}

pub fn move_path(src: &Path, dst: &Path) -> Result<(), String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    copy_path(src, dst)?;
    remove_path(src)
}

pub fn remove_path(path: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if meta.is_dir() && !meta.file_type().is_symlink() {
        fs::remove_dir_all(path).map_err(|e| e.to_string())
    } else {
        fs::remove_file(path).map_err(|e| e.to_string())
    }
}

pub fn rename_path(path: &Path, new_name: &str) -> Result<PathBuf, String> {
    let new_name = new_name.trim();
    if new_name.is_empty() || new_name.contains('/') {
        return Err("nome inválido".to_string());
    }
    let parent = path.parent().ok_or("caminho sem pasta pai")?;
    let dst = parent.join(new_name);
    if dst == path {
        return Ok(dst);
    }
    if dst.exists() {
        return Err(format!("já existe um item chamado {new_name}"));
    }
    fs::rename(path, &dst).map_err(|e| e.to_string())?;
    Ok(dst)
}

pub fn duplicate_path(path: &Path) -> Result<PathBuf, String> {
    let parent = path.parent().ok_or("caminho sem pasta pai")?;
    let name = path
        .file_name()
        .ok_or("caminho inválido")?
        .to_string_lossy()
        .to_string();
    let (stem, ext) = util::split_name(&name);
    let stem = format!("{stem} (cópia)");
    let dst = util::unique_path(parent, &stem, &ext);
    copy_path(path, &dst)?;
    Ok(dst)
}

/// Propriedades completas de um item (usado no painel direito e no menu de contexto).
pub fn properties(path: &Path) -> Result<serde_json::Value, String> {
    use serde_json::json;
    let meta = fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string());
    let is_dir = meta.is_dir();
    let category = category_for(&name, is_dir);
    let (_, ext) = util::split_name(&name);
    let children = if is_dir {
        fs::read_dir(path).map(|r| r.flatten().count() as u64).unwrap_or(0)
    } else {
        0
    };
    let mut value = json!({
        "name": name,
        "path": path.to_string_lossy(),
        "isDir": is_dir,
        "category": category,
        "ext": ext,
        "size": meta.len(),
        "sizeHuman": util::human_size(meta.len()),
        "modified": util::mtime_secs(path),
        "readonly": meta.permissions().readonly(),
        "children": children,
        "symlink": meta.file_type().is_symlink(),
        "mime": mime_for(&ext, is_dir),
    });
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        use std::os::unix::fs::PermissionsExt;
        let mode = meta.permissions().mode();
        value["mode"] = json!(format!("{:o}", mode & 0o7777));
        value["uid"] = json!(meta.uid());
        value["gid"] = json!(meta.gid());
        value["inode"] = json!(meta.ino());
        value["links"] = json!(meta.nlink());
        value["owner"] = json!(user_name(meta.uid()));
        value["group"] = json!(group_name(meta.gid()));
    }
    if !is_dir && matches!(category, "image" | "video" | "audio") {
        if let Ok(info) = crate::media::probe(path) {
            if let Ok(info_value) = serde_json::to_value(info) {
                value["media"] = info_value;
            }
        }
    }
    Ok(value)
}

pub fn user_name(uid: u32) -> String {
    fs::read_to_string("/etc/passwd")
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.split(':').nth(2).map(|v| v == uid.to_string()).unwrap_or(false))
                .and_then(|l| l.split(':').next().map(|v| v.to_string()))
        })
        .unwrap_or_else(|| uid.to_string())
}

pub fn group_name(gid: u32) -> String {
    fs::read_to_string("/etc/group")
        .ok()
        .and_then(|s| {
            s.lines()
                .find(|l| l.split(':').nth(2).map(|v| v == gid.to_string()).unwrap_or(false))
                .and_then(|l| l.split(':').next().map(|v| v.to_string()))
        })
        .unwrap_or_else(|| gid.to_string())
}

pub fn mime_for(ext: &str, is_dir: bool) -> String {
    if is_dir {
        return "inode/directory".to_string();
    }
    let mime = match ext {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "svg" => "image/svg+xml",
        "svgz" => "image/svg+xml-compressed",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "tga" => "image/x-tga",
        "dds" => "image/vnd-ms.dds",
        "exr" => "image/x-exr",
        "qoi" => "image/qoi",
        "ico" => "image/vnd.microsoft.icon",
        "jxl" => "image/jxl",
        "xcf" => "image/x-xcf",
        "psd" => "image/vnd.adobe.photoshop",
        "mp4" | "m4v" => "video/mp4",
        "mkv" => "video/x-matroska",
        "webm" => "video/webm",
        "avi" => "video/x-msvideo",
        "mov" => "video/quicktime",
        "flv" => "video/x-flv",
        "wmv" => "video/x-ms-wmv",
        "mpg" | "mpeg" => "video/mpeg",
        "m2ts" => "video/mp2t",
        "3gp" => "video/3gpp",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "opus" => "audio/opus",
        "aac" => "audio/aac",
        "m4a" => "audio/mp4",
        "wma" => "audio/x-ms-wma",
        "aiff" | "aif" => "audio/x-aiff",
        "alac" => "audio/x-alac",
        "mid" => "audio/midi",
        "pdf" => "application/pdf",
        "epub" => "application/epub+zip",
        "mobi" => "application/x-mobipocket-ebook",
        "azw3" => "application/vnd.amazon.ebook",
        "djvu" => "image/vnd.djvu",
        "cbz" => "application/vnd.comicbook+zip",
        "cbr" => "application/vnd.comicbook-rar",
        "cb7" => "application/x-cb7",
        "cbt" => "application/x-cbt",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "odt" => "application/vnd.oasis.opendocument.text",
        "rtf" => "application/rtf",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odp" => "application/vnd.oasis.opendocument.presentation",
        "csv" => "text/csv",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttc" => "font/collection",
        "zip" => "application/zip",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/vnd.rar",
        "tar" => "application/x-tar",
        "gz" | "tgz" => "application/gzip",
        "xz" | "txz" => "application/x-xz",
        "bz2" => "application/x-bzip2",
        "deb" => "application/vnd.debian.binary-package",
        "rpm" => "application/x-rpm",
        "sh" => "application/x-shellscript",
        "txt" | "md" | "markdown" | "log" | "nfo" => "text/plain",
        "json" => "application/json",
        "xml" => "application/xml",
        "html" | "htm" => "text/html",
        _ => "application/octet-stream",
    };
    mime.to_string()
}

/// Procura duplicados comparando tamanho e depois SHA-256.
pub fn find_duplicates(roots: &[PathBuf], max_files: usize) -> Vec<serde_json::Value> {
    use serde_json::json;
    let mut by_size: HashMap<u64, Vec<PathBuf>> = HashMap::new();
    let mut seen = 0usize;
    for root in roots {
        for item in WalkDir::new(root)
            .follow_links(false)
            .max_depth(10)
            .into_iter()
            .filter_entry(|e| {
                let name = e.file_name().to_string_lossy();
                !(e.depth() > 0 && name.starts_with('.'))
            })
            .flatten()
        {
            if seen >= max_files {
                break;
            }
            if !item.file_type().is_file() {
                continue;
            }
            let Ok(meta) = item.metadata() else { continue };
            if meta.len() < 1024 {
                continue;
            }
            by_size.entry(meta.len()).or_default().push(item.path().to_path_buf());
            seen += 1;
        }
    }
    let mut groups = Vec::new();
    for (size, paths) in by_size.into_iter().filter(|(_, v)| v.len() > 1) {
        let mut by_hash: HashMap<String, Vec<PathBuf>> = HashMap::new();
        for path in paths {
            if let Ok(hash) = sha256_file(&path) {
                by_hash.entry(hash).or_default().push(path);
            }
        }
        for (hash, files) in by_hash.into_iter().filter(|(_, v)| v.len() > 1) {
            groups.push(json!({
                "hash": hash,
                "size": size,
                "sizeHuman": util::human_size(size),
                "files": files.iter().map(|p| p.to_string_lossy().to_string()).collect::<Vec<_>>(),
            }));
        }
    }
    groups
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>())
}
