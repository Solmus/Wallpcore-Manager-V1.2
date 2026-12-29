//! Verificação de atualizações no GitHub Releases e download do instalador.
//!
//! Usa `curl` (preferido) ou `wget` para falar com a API pública do GitHub e
//! baixar o pacote da release mais recente, informando o progresso em bytes.

use std::cmp::Ordering;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

use serde_json::{json, Value};

use crate::util;

pub const REPO: &str = "Solmus/Wallpcore-Manager";
pub const LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/Solmus/Wallpcore-Manager/releases/latest";
pub const RELEASE_DOWNLOAD_PREFIX: &str =
    "https://github.com/Solmus/Wallpcore-Manager/releases/download/";
pub const UP_TO_DATE_MESSAGE: &str = "Seu Wallpcore Manager já está na última versão";

fn version_parts(version: &str) -> Vec<u64> {
    let trimmed = version.trim().trim_start_matches(|c| c == 'v' || c == 'V');
    let core = trimmed.split(['-', '+']).next().unwrap_or(trimmed);
    core.split('.')
        .map(|part| {
            part.chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse::<u64>()
                .unwrap_or(0)
        })
        .collect()
}

/// Compara versões semânticas simples (`1.4.0`, `v1.4.1`, `1.5.0-beta`).
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let mut left = version_parts(a);
    let mut right = version_parts(b);
    let len = left.len().max(right.len());
    left.resize(len, 0);
    right.resize(len, 0);
    left.cmp(&right)
}

fn first_line(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("erro desconhecido")
        .to_string()
}

fn http_get(url: &str) -> Result<String, String> {
    if let Some(curl) = util::which("curl") {
        let output = Command::new(curl)
            .arg("-fsSL")
            .arg("--connect-timeout")
            .arg("15")
            .arg("--max-time")
            .arg("35")
            .arg("-H")
            .arg("Accept: application/vnd.github+json")
            .arg("-H")
            .arg("User-Agent: Wallpcore-Manager")
            .arg("-H")
            .arg("X-GitHub-Api-Version: 2022-11-28")
            .arg(url)
            .output()
            .map_err(|e| format!("falha ao executar curl: {e}"))?;
        if output.status.success() {
            return Ok(String::from_utf8_lossy(&output.stdout).to_string());
        }
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "não foi possível consultar o GitHub ({}): {}",
            output.status,
            first_line(&err)
        ));
    }
    if let Some(wget) = util::which("wget") {
        let output = Command::new(wget)
            .arg("-q")
            .arg("-O")
            .arg("-")
            .arg("--timeout=30")
            .arg("--header=Accept: application/vnd.github+json")
            .arg("--header=User-Agent: Wallpcore-Manager")
            .arg(url)
            .output()
            .map_err(|e| format!("falha ao executar wget: {e}"))?;
        if output.status.success() {
            return Ok(String::from_utf8_lossy(&output.stdout).to_string());
        }
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "não foi possível consultar o GitHub ({}): {}",
            output.status,
            first_line(&err)
        ));
    }
    Err("nem curl nem wget estão instalados; instale curl para verificar atualizações".into())
}

fn pick_asset(assets: &[Value]) -> Option<Value> {
    let mut deb: Option<&Value> = None;
    let mut appimage: Option<&Value> = None;
    for asset in assets {
        let name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let lower = name.to_lowercase();
        if lower.ends_with(".deb") {
            if lower.contains("amd64") {
                deb = Some(asset);
                break;
            }
            if deb.is_none() {
                deb = Some(asset);
            }
        } else if lower.ends_with(".appimage") && appimage.is_none() {
            appimage = Some(asset);
        }
    }
    let chosen = deb.or(appimage)?;
    let name = chosen
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let url = chosen
        .get("browser_download_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if name.is_empty() || url.is_empty() {
        return None;
    }
    let size = chosen.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
    let digest = chosen
        .get("digest")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let sha256 = digest
        .strip_prefix("sha256:")
        .or_else(|| if digest.len() == 64 { Some(digest) } else { None })
        .unwrap_or("")
        .to_string();
    let kind = if name.to_lowercase().ends_with(".deb") {
        "deb"
    } else {
        "appimage"
    };
    Some(json!({
        "name": name,
        "url": url,
        "size": size,
        "sha256": sha256,
        "kind": kind,
    }))
}

/// Consulta a release mais recente do repositório oficial no GitHub.
pub fn fetch_latest() -> Result<Value, String> {
    let body = http_get(LATEST_RELEASE_URL)?;
    let value: Value =
        serde_json::from_str(&body).map_err(|e| format!("resposta inválida do GitHub: {e}"))?;
    if let Some(message) = value.get("message").and_then(|v| v.as_str()) {
        return Err(format!("GitHub: {message}"));
    }
    let tag = value
        .get("tag_name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| "a resposta do GitHub não trouxe tag_name".to_string())?;
    let latest_version = tag.trim_start_matches(|c| c == 'v' || c == 'V').to_string();
    let current_version = crate::APP_VERSION.to_string();
    let has_update = compare_versions(&latest_version, &current_version) == Ordering::Greater;
    let up_to_date = !has_update;
    let release_name = value
        .get("name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("Wallpcore Manager {tag}"));
    let notes = value
        .get("body")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let html_url = value
        .get("html_url")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let published_at = value
        .get("published_at")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let assets = value
        .get("assets")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let asset = pick_asset(&assets);
    let message = if up_to_date {
        UP_TO_DATE_MESSAGE.to_string()
    } else {
        format!("Nova versão disponível: {release_name} ({latest_version})")
    };
    Ok(json!({
        "currentVersion": current_version,
        "currentName": crate::APP_NAME,
        "latestTag": tag,
        "latestVersion": latest_version,
        "latestName": release_name,
        "notes": notes,
        "htmlUrl": html_url,
        "publishedAt": published_at,
        "hasUpdate": has_update,
        "upToDate": up_to_date,
        "message": message,
        "asset": asset,
    }))
}

/// Baixa `url` para `dest` acompanhando o progresso (bytes baixados, total).
/// Verifica o SHA-256 quando informado e só substitui `dest` ao final.
pub fn download_file<F: FnMut(u64, u64)>(
    url: &str,
    dest: &Path,
    expected_total: u64,
    expected_sha256: &str,
    on_progress: &mut F,
) -> Result<u64, String> {
    if !url.starts_with(RELEASE_DOWNLOAD_PREFIX) {
        return Err("URL de download fora do repositório oficial".into());
    }
    let parent = dest
        .parent()
        .ok_or_else(|| "caminho de destino inválido".to_string())?;
    util::ensure_dir(parent)
        .map_err(|e| format!("não foi possível criar {}: {e}", parent.display()))?;
    let tmp = Path::new(&format!("{}.part", dest.display())).to_path_buf();
    let _ = std::fs::remove_file(&tmp);

    let mut command = if let Some(curl) = util::which("curl") {
        let mut c = Command::new(curl);
        c.arg("-L")
            .arg("--fail")
            .arg("--retry")
            .arg("3")
            .arg("--retry-delay")
            .arg("2")
            .arg("--connect-timeout")
            .arg("20")
            .arg("-o")
            .arg(&tmp)
            .arg(url);
        c
    } else if let Some(wget) = util::which("wget") {
        let mut c = Command::new(wget);
        c.arg("-q")
            .arg("--tries=3")
            .arg("--timeout=30")
            .arg("-O")
            .arg(&tmp)
            .arg(url);
        c
    } else {
        return Err("nem curl nem wget está instalado; não é possível baixar a atualização".into());
    };
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|e| format!("falha ao iniciar download: {e}"))?;
    let stderr = child.stderr.take();
    let err_handle = std::thread::spawn(move || {
        let mut text = String::new();
        if let Some(mut pipe) = stderr {
            let _ = pipe.read_to_string(&mut text);
        }
        text
    });

    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                let got = std::fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
                let shown_total = if expected_total > 0 {
                    expected_total
                } else {
                    got
                };
                on_progress(got, shown_total);
                std::thread::sleep(Duration::from_millis(120));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = std::fs::remove_file(&tmp);
                return Err(format!("falha ao acompanhar o download: {e}"));
            }
        }
    };
    let err_text = err_handle.join().unwrap_or_default();
    if !status.success() {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!(
            "download falhou ({}): {}",
            status,
            first_line(&err_text)
        ));
    }
    let size = std::fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
    if expected_total > 0 && size != expected_total {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!(
            "download incompleto: {size} de {expected_total} bytes"
        ));
    }
    if !expected_sha256.is_empty() {
        let got = crate::files::sha256_file(&tmp)?;
        if !got.eq_ignore_ascii_case(expected_sha256) {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!(
                "SHA-256 do download não confere (esperado {expected_sha256}, obtido {got})"
            ));
        }
    }
    if dest.exists() {
        let _ = std::fs::remove_file(dest);
    }
    std::fs::rename(&tmp, dest)
        .map_err(|e| format!("não foi possível salvar {}: {e}", dest.display()))?;
    let final_total = size.max(expected_total);
    on_progress(final_total, final_total);
    Ok(size)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions() {
        assert_eq!(compare_versions("v1.4.0", "1.4.0"), Ordering::Equal);
        assert_eq!(compare_versions("1.5.0", "1.4.0"), Ordering::Greater);
        assert_eq!(compare_versions("1.10.0", "1.9.9"), Ordering::Greater);
        assert_eq!(compare_versions("1.3.0", "1.4.0"), Ordering::Less);
        assert_eq!(compare_versions("v1.4.1-beta", "1.4.0"), Ordering::Greater);
    }
}
