//! Lixeira no padrão freedesktop.org (compartilhada com o Nautilus/GNOME).
//!
//! Estrutura:
//!   ~/.local/share/Trash/files/<nome>
//!   ~/.local/share/Trash/info/<nome>.trashinfo
//!
//! O arquivo `.trashinfo` guarda o caminho original (URL-encoded) e a data.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::util;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    pub name: String,
    pub path: String,
    pub original: String,
    pub deleted_at: String,
    pub is_dir: bool,
    pub size: u64,
    pub ext: String,
}

pub fn trash_dir() -> PathBuf {
    util::home().join(".local/share/Trash")
}

fn files_dir() -> PathBuf {
    trash_dir().join("files")
}

fn info_dir() -> PathBuf {
    trash_dir().join("info")
}

fn ensure() -> Result<(), String> {
    util::ensure_dir(&files_dir()).map_err(|e| e.to_string())?;
    util::ensure_dir(&info_dir()).map_err(|e| e.to_string())
}

fn info_path(name: &str) -> PathBuf {
    info_dir().join(format!("{name}.trashinfo"))
}

fn read_original(name: &str) -> Option<String> {
    let text = fs::read_to_string(info_path(name)).ok()?;
    for line in text.lines() {
        if let Some(value) = line.strip_prefix("Path=") {
            return Some(util::percent_decode(value));
        }
    }
    None
}

fn read_date(name: &str) -> Option<String> {
    let text = fs::read_to_string(info_path(name)).ok()?;
    for line in text.lines() {
        if let Some(value) = line.strip_prefix("DeletionDate=") {
            return Some(value.to_string());
        }
    }
    None
}

pub fn list() -> Vec<TrashItem> {
    let mut items = Vec::new();
    let Ok(read) = fs::read_dir(files_dir()) else {
        return items;
    };
    for entry in read.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let is_dir = path.is_dir();
        let (_, ext) = util::split_name(&name);
        let size = if is_dir {
            dir_size(&path)
        } else {
            fs::metadata(&path).map(|m| m.len()).unwrap_or(0)
        };
        items.push(TrashItem {
            original: read_original(&name).unwrap_or_default(),
            deleted_at: read_date(&name).unwrap_or_default(),
            name,
            path: path.to_string_lossy().to_string(),
            is_dir,
            size,
            ext,
        });
    }
    items.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
    items
}

fn dir_size(path: &Path) -> u64 {
    walkdir::WalkDir::new(path)
        .into_iter()
        .flatten()
        .filter_map(|e| e.metadata().ok())
        .filter(|m| m.is_file())
        .map(|m| m.len())
        .sum()
}

/// Move um item para a lixeira (rename quando possível, cópia como fallback).
pub fn move_to_trash(path: &Path) -> Result<String, String> {
    ensure()?;
    let meta = fs::symlink_metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let name = path
        .file_name()
        .ok_or("caminho inválido")?
        .to_string_lossy()
        .to_string();
    let target_name = free_name(&name);
    let target = files_dir().join(&target_name);
    let info = info_path(&target_name);
    let original = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let body = format!(
        "[Trash Info]\nPath={}\nDeletionDate={}\n",
        util::percent_encode(&original.to_string_lossy()),
        util::now_iso()
    );
    fs::write(&info, body).map_err(|e| e.to_string())?;
    if fs::rename(path, &target).is_err() {
        if let Err(err) = crate::files::move_path(path, &target) {
            let _ = fs::remove_file(&info);
            return Err(format!("não foi possível mover para a lixeira: {err}"));
        }
    }
    let _ = meta;
    Ok(format!("{target_name} movido para a lixeira"))
}

fn free_name(name: &str) -> String {
    if !files_dir().join(name).exists() && !info_path(name).exists() {
        return name.to_string();
    }
    let (stem, ext) = util::split_name(name);
    let mut n = 2;
    loop {
        let candidate = if ext.is_empty() {
            format!("{stem}.{n}")
        } else {
            format!("{stem}.{n}.{ext}")
        };
        if !files_dir().join(&candidate).exists() && !info_path(&candidate).exists() {
            return candidate;
        }
        n += 1;
    }
}

pub fn restore(name: &str) -> Result<String, String> {
    let source = files_dir().join(name);
    if !source.exists() {
        return Err("item não encontrado na lixeira".to_string());
    }
    let original = read_original(name).ok_or("metadados da lixeira ausentes")?;
    let mut target = PathBuf::from(&original);
    if target.exists() {
        let parent = target.parent().ok_or("caminho original inválido")?;
        let (stem, ext) = util::split_name(name);
        target = util::unique_path(parent, &format!("{stem} (restaurado)"), &ext);
    }
    crate::files::move_path(&source, &target)?;
    let _ = fs::remove_file(info_path(name));
    Ok(format!("Restaurado em {}", target.display()))
}

pub fn delete_permanent(name: &str) -> Result<(), String> {
    let source = files_dir().join(name);
    if source.exists() {
        crate::files::remove_path(&source)?;
    }
    let _ = fs::remove_file(info_path(name));
    Ok(())
}

pub fn empty() -> Result<u64, String> {
    let mut count = 0;
    if let Ok(read) = fs::read_dir(files_dir()) {
        for entry in read.flatten() {
            let path = entry.path();
            let _ = crate::files::remove_path(&path);
            count += 1;
        }
    }
    if let Ok(read) = fs::read_dir(info_dir()) {
        for entry in read.flatten() {
            let _ = fs::remove_file(entry.path());
        }
    }
    Ok(count)
}
