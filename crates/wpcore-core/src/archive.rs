//! Compactação e extração usando as ferramentas do sistema.

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

use crate::util;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveFormat {
    pub id: String,
    pub label: String,
    pub ext: String,
    pub available: bool,
}

pub fn formats() -> Vec<ArchiveFormat> {
    vec![
        ArchiveFormat {
            id: "zip".into(),
            label: "ZIP".into(),
            ext: "zip".into(),
            available: util::which("zip").is_some(),
        },
        ArchiveFormat {
            id: "7z".into(),
            label: "7-Zip".into(),
            ext: "7z".into(),
            available: util::which("7z").is_some() || util::which("7za").is_some(),
        },
        ArchiveFormat {
            id: "tar.gz".into(),
            label: "TAR.GZ".into(),
            ext: "tar.gz".into(),
            available: util::which("tar").is_some(),
        },
        ArchiveFormat {
            id: "tar.xz".into(),
            label: "TAR.XZ".into(),
            ext: "tar.xz".into(),
            available: util::which("tar").is_some(),
        },
        ArchiveFormat {
            id: "rar".into(),
            label: "RAR".into(),
            ext: "rar".into(),
            available: util::which("rar").is_some(),
        },
    ]
}

fn seven_zip() -> Option<String> {
    for bin in ["7z", "7za", "7zz"] {
        if util::which(bin).is_some() {
            return Some(bin.to_string());
        }
    }
    None
}

/// Cria um arquivo compactado em `dest_dir` com o nome `name`.
pub fn create(paths: &[PathBuf], dest_dir: &Path, name: &str, format: &str) -> Result<PathBuf, String> {
    if paths.is_empty() {
        return Err("nenhum item selecionado".into());
    }
    util::ensure_dir(dest_dir).map_err(|e| e.to_string())?;
    let stem = if name.trim().is_empty() {
        paths[0]
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "arquivo".into())
    } else {
        name.trim().to_string()
    };
    let dest = match format {
        "zip" => dest_dir.join(format!("{stem}.zip")),
        "7z" => dest_dir.join(format!("{stem}.7z")),
        "tar.gz" => dest_dir.join(format!("{stem}.tar.gz")),
        "tar.xz" => dest_dir.join(format!("{stem}.tar.xz")),
        "rar" => dest_dir.join(format!("{stem}.rar")),
        other => return Err(format!("formato desconhecido: {other}")),
    };
    let dest_name = dest
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let (dest_stem, dest_ext) = util::split_name(&dest_name);
    let dest = util::unique_path(dest_dir, &dest_stem, &dest_ext);
    let parent = paths[0].parent().unwrap_or_else(|| Path::new("/"));

    let mut cmd = match format {
        "zip" => {
            let mut c = Command::new("zip");
            c.arg("-r").arg("-q").arg(&dest);
            for p in paths {
                if let Some(name) = p.file_name() {
                    c.arg(name);
                }
            }
            c.current_dir(parent);
            c
        }
        "7z" => {
            let bin = seven_zip().ok_or("7-Zip não instalado (instale p7zip-full)")?;
            let mut c = Command::new(bin);
            c.arg("a").arg("-bd").arg("-y").arg(&dest);
            for p in paths {
                c.arg(p);
            }
            c
        }
        "tar.gz" => {
            let mut c = Command::new("tar");
            c.arg("-czf").arg(&dest).arg("-C").arg(parent);
            for p in paths {
                if let Some(name) = p.file_name() {
                    c.arg(name);
                }
            }
            c
        }
        "tar.xz" => {
            let mut c = Command::new("tar");
            c.arg("-cJf").arg(&dest).arg("-C").arg(parent);
            for p in paths {
                if let Some(name) = p.file_name() {
                    c.arg(name);
                }
            }
            c
        }
        "rar" => {
            if util::which("rar").is_none() {
                return Err("RAR não instalado (o formato é proprietário; instale o pacote rar)".into());
            }
            let mut c = Command::new("rar");
            c.arg("a").arg("-idq").arg(&dest);
            for p in paths {
                c.arg(p);
            }
            c
        }
        _ => unreachable!(),
    };
    let out = cmd.output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(dest)
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

pub fn extract(archive: &Path, dest_dir: &Path) -> Result<PathBuf, String> {
    util::ensure_dir(dest_dir).map_err(|e| e.to_string())?;
    let name = archive
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let mut cmd = if name.ends_with(".zip") {
        let mut c = Command::new("unzip");
        c.arg("-o").arg("-q").arg(archive).arg("-d").arg(dest_dir);
        c
    } else if name.ends_with(".tar")
        || name.ends_with(".tar.gz")
        || name.ends_with(".tgz")
        || name.ends_with(".tar.xz")
        || name.ends_with(".txz")
        || name.ends_with(".tar.bz2")
    {
        let mut c = Command::new("tar");
        c.arg("-xf").arg(archive).arg("-C").arg(dest_dir);
        c
    } else if name.ends_with(".7z") || name.ends_with(".rar") || name.ends_with(".iso") {
        let bin = seven_zip().ok_or("7-Zip não instalado (instale p7zip-full)")?;
        let mut c = Command::new(bin);
        c.arg("x").arg("-y").arg("-bd").arg(archive).arg(format!("-o{}", dest_dir.display()));
        c
    } else {
        return Err(format!("formato não suportado: {name}"));
    };
    let out = cmd.output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(dest_dir.to_path_buf())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

/// Nome de pasta padrão para "Extrair para…" (sem extensão).
pub fn default_extract_dir(archive: &Path) -> PathBuf {
    let parent = archive.parent().unwrap_or_else(|| Path::new("/"));
    let name = archive
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let stem = name
        .trim_end_matches(".tar.gz")
        .trim_end_matches(".tar.xz")
        .trim_end_matches(".tar.bz2")
        .trim_end_matches(".zip")
        .trim_end_matches(".7z")
        .trim_end_matches(".rar");
    parent.join(stem)
}

pub fn is_archive(path: &Path) -> bool {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    [
        ".zip", ".7z", ".rar", ".tar", ".tar.gz", ".tgz", ".tar.xz", ".txz", ".tar.bz2", ".iso",
    ]
    .iter()
    .any(|ext| name.ends_with(ext))
}
