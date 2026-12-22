//! Metadados e miniaturas via ffprobe/ffmpeg (já usados pelo app original).

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use serde_json::Value;

use crate::util;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub kind: String,
    pub width: u32,
    pub height: u32,
    pub duration: f64,
    pub bitrate: u64,
    pub codec: String,
    pub fps: f64,
    pub audio_codec: String,
    pub sample_rate: u32,
    pub channels: u32,
    pub pix_fmt: String,
}

pub fn probe(path: &Path) -> Result<MediaInfo, String> {
    if util::which("ffprobe").is_none() {
        return Err("ffprobe não encontrado".into());
    }
    let out = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            "--",
        ])
        .arg(path)
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let json: Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    let mut info = MediaInfo::default();
    info.kind = match crate::files::category_for(
        &path.file_name().unwrap_or_default().to_string_lossy(),
        false,
    ) {
        c if c == "video" => "video",
        c if c == "audio" => "audio",
        c if c == "image" => "image",
        _ => "other",
    }
    .to_string();
    if let Some(format) = json.get("format") {
        info.duration = num(format.get("duration"));
        info.bitrate = num(format.get("bit_rate")) as u64;
    }
    if let Some(streams) = json.get("streams").and_then(|s| s.as_array()) {
        for stream in streams {
            let codec_type = stream.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
            if codec_type == "video" && info.width == 0 {
                info.width = num(stream.get("width")) as u32;
                info.height = num(stream.get("height")) as u32;
                info.codec = stream
                    .get("codec_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                info.pix_fmt = stream
                    .get("pix_fmt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                info.fps = parse_rate(
                    stream
                        .get("avg_frame_rate")
                        .and_then(|v| v.as_str())
                        .or_else(|| stream.get("r_frame_rate").and_then(|v| v.as_str()))
                        .unwrap_or("0/1"),
                );
                if info.duration == 0.0 {
                    info.duration = num(stream.get("duration"));
                }
                if info.bitrate == 0 {
                    info.bitrate = num(stream.get("bit_rate")) as u64;
                }
            } else if codec_type == "audio" && info.audio_codec.is_empty() {
                info.audio_codec = stream
                    .get("codec_name")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                info.sample_rate = num(stream.get("sample_rate")) as u32;
                info.channels = num(stream.get("channels")) as u32;
            }
        }
    }
    if info.duration == 0.0 && info.kind == "image" {
        info.duration = 0.0;
    }
    Ok(info)
}

fn num(value: Option<&Value>) -> f64 {
    value
        .and_then(|v| {
            v.as_f64()
                .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
        })
        .unwrap_or(0.0)
}

fn parse_rate(rate: &str) -> f64 {
    let mut parts = rate.split('/');
    let num: f64 = parts.next().and_then(|v| v.parse().ok()).unwrap_or(0.0);
    let den: f64 = parts.next().and_then(|v| v.parse().ok()).unwrap_or(1.0);
    if den == 0.0 {
        0.0
    } else {
        num / den
    }
}

/// Gera (ou reutiliza) uma miniatura JPEG em cache.
pub fn thumbnail(path: &Path, size: u32) -> Result<PathBuf, String> {
    if util::which("ffmpeg").is_none() {
        return Err("ffmpeg não encontrado".into());
    }
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    let key = format!(
        "{}:{}:{}:{}",
        path.display(),
        meta.len(),
        util::mtime_secs(path),
        size
    );
    let hash = crate::net::sha256_hex(key.as_bytes());
    let dir = util::cache_dir().join("thumbs");
    util::ensure_dir(&dir).map_err(|e| e.to_string())?;
    let out = dir.join(format!("{}.jpg", &hash[..24]));
    if out.exists() && std::fs::metadata(&out).map(|m| m.len() > 0).unwrap_or(false) {
        return Ok(out);
    }
    let scale = format!(
        "scale=w='min({size},iw)':h='min({size},ih)':force_original_aspect_ratio=decrease"
    );
    let kind = crate::files::category_for(
        &path.file_name().unwrap_or_default().to_string_lossy(),
        false,
    );
    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    if kind == "video" {
        cmd.args(["-ss", "1"]);
    }
    cmd.arg("-i").arg(path);
    if kind == "video" {
        cmd.args(["-frames:v", "1"]);
    }
    cmd.args(["-vf", &scale, "-q:v", "4", "-f", "mjpeg"])
        .arg(&out);
    let result = cmd.output().map_err(|e| e.to_string())?;
    if !result.status.success() {
        let _ = std::fs::remove_file(&out);
        // Vídeos muito curtos (menos de 1 s) não têm frame em -ss 1: tenta o início.
        if kind == "video" {
            let mut retry = Command::new("ffmpeg");
            retry.args(["-y", "-hide_banner", "-loglevel", "error", "-i"]);
            retry.arg(path);
            retry.args(["-frames:v", "1", "-vf", &scale, "-q:v", "4", "-f", "mjpeg"]).arg(&out);
            let second = retry.output().map_err(|e| e.to_string())?;
            if second.status.success() {
                return Ok(out);
            }
            let _ = std::fs::remove_file(&out);
            return Err(String::from_utf8_lossy(&second.stderr).trim().to_string());
        }
        return Err(String::from_utf8_lossy(&result.stderr).trim().to_string());
    }
    Ok(out)
}

/// Extrai um frame no instante pedido (captura de tela da prévia).
pub fn capture_frame(path: &Path, seconds: f64, dest: &Path) -> Result<PathBuf, String> {
    let result = Command::new("ffmpeg")
        .args(["-y", "-hide_banner", "-loglevel", "error", "-ss"])
        .arg(format!("{seconds:.3}"))
        .arg("-i")
        .arg(path)
        .args(["-frames:v", "1", "-q:v", "2"])
        .arg(dest)
        .output()
        .map_err(|e| e.to_string())?;
    if result.status.success() {
        Ok(dest.to_path_buf())
    } else {
        Err(String::from_utf8_lossy(&result.stderr).trim().to_string())
    }
}

// ---------------------------------------------------------------------------
// Miniaturas do GNOME (freedesktop Thumbnail Managing Standard)
// ---------------------------------------------------------------------------

use std::collections::HashSet;
use std::fs;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

use crate::files;

static THUMB_TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug)]
struct ThumbnailerRule {
    exec: Vec<String>,
    mimes: Vec<String>,
}

static THUMBNAILERS: OnceLock<Vec<ThumbnailerRule>> = OnceLock::new();

/// Implementação MD5 (RFC 1321) usada para o nome do arquivo no cache do GNOME
/// (`md5("file:///caminho")` + `.png`).
fn md5_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
        0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
        0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
        0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
        0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
        0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
        0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
        0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
    ];
    const S: [u32; 64] = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
        5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
        4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_le_bytes());

    let mut a0: u32 = 0x67452301;
    let mut b0: u32 = 0xefcdab89;
    let mut c0: u32 = 0x98badcfe;
    let mut d0: u32 = 0x10325476;

    for chunk in msg.chunks_exact(64) {
        let mut m = [0u32; 16];
        for (i, slot) in m.iter_mut().enumerate() {
            *slot = u32::from_le_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        let (mut a, mut b, mut c, mut d) = (a0, b0, c0, d0);
        for i in 0..64 {
            let (f, g) = if i < 16 {
                ((b & c) | (!b & d), i)
            } else if i < 32 {
                ((d & b) | (!d & c), (5 * i + 1) % 16)
            } else if i < 48 {
                (b ^ c ^ d, (3 * i + 5) % 16)
            } else {
                (c ^ (b | !d), (7 * i) % 16)
            };
            let tmp = d;
            d = c;
            c = b;
            let sum = a.wrapping_add(f).wrapping_add(K[i]).wrapping_add(m[g]);
            b = b.wrapping_add(sum.rotate_left(S[i]));
            a = tmp;
        }
        a0 = a0.wrapping_add(a);
        b0 = b0.wrapping_add(b);
        c0 = c0.wrapping_add(c);
        d0 = d0.wrapping_add(d);
    }
    let mut out = String::with_capacity(32);
    for word in [a0, b0, c0, d0] {
        for byte in word.to_le_bytes() {
            out.push_str(&format!("{byte:02x}"));
        }
    }
    out
}

fn file_uri(path: &Path) -> String {
    let raw = path.to_string_lossy();
    format!("file://{}", util::percent_encode(&raw))
}

fn gnome_thumbnail_root() -> PathBuf {
    dirs::cache_dir()
        .unwrap_or_else(|| util::home().join(".cache"))
        .join("thumbnails")
}

fn split_exec(input: &str) -> Vec<String> {
    let mut args = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut chars = input.chars();
    while let Some(c) = chars.next() {
        match quote {
            Some(q) => {
                if c == q {
                    quote = None;
                } else if c == '\\' && q == '"' {
                    if let Some(next) = chars.next() {
                        cur.push(next);
                    }
                } else {
                    cur.push(c);
                }
            }
            None => {
                if c == '\'' || c == '"' {
                    quote = Some(c);
                } else if c == '\\' {
                    if let Some(next) = chars.next() {
                        cur.push(next);
                    }
                } else if c.is_whitespace() {
                    if !cur.is_empty() {
                        args.push(std::mem::take(&mut cur));
                    }
                } else {
                    cur.push(c);
                }
            }
        }
    }
    if !cur.is_empty() {
        args.push(cur);
    }
    args
}

fn parse_thumbnailer(path: &Path) -> Option<ThumbnailerRule> {
    let content = fs::read_to_string(path).ok()?;
    let mut exec: Option<Vec<String>> = None;
    let mut try_exec: Option<String> = None;
    let mut mimes: Vec<String> = Vec::new();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        match key.trim() {
            "Exec" => exec = Some(split_exec(value.trim())),
            "TryExec" => try_exec = Some(value.trim().to_string()),
            "MimeType" => {
                mimes = value
                    .split(';')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            _ => {}
        }
    }
    if let Some(te) = try_exec {
        if !te.is_empty() && util::which(&te).is_none() {
            return None;
        }
    }
    let exec = exec?;
    if exec.is_empty() || mimes.is_empty() {
        return None;
    }
    if util::which(&exec[0]).is_none() {
        return None;
    }
    Some(ThumbnailerRule { exec, mimes })
}

fn load_thumbnailers() -> Vec<ThumbnailerRule> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(home) = dirs::home_dir() {
        dirs.push(home.join(".local/share/thumbnailers"));
    }
    if let Some(data) = dirs::data_dir() {
        dirs.push(data.join("thumbnailers"));
    }
    if let Ok(xdg) = std::env::var("XDG_DATA_DIRS") {
        for part in xdg.split(':').filter(|p| !p.is_empty()) {
            dirs.push(PathBuf::from(part).join("thumbnailers"));
        }
    }
    dirs.push(PathBuf::from("/usr/local/share/thumbnailers"));
    dirs.push(PathBuf::from("/usr/share/thumbnailers"));

    let mut seen: HashSet<PathBuf> = HashSet::new();
    let mut rules = Vec::new();
    for dir in dirs {
        if !seen.insert(dir.clone()) {
            continue;
        }
        let Ok(read) = fs::read_dir(&dir) else {
            continue;
        };
        let mut files: Vec<PathBuf> = read
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().map(|e| e == "thumbnailer").unwrap_or(false))
            .collect();
        files.sort();
        for file in files {
            if let Some(rule) = parse_thumbnailer(&file) {
                rules.push(rule);
            }
        }
    }
    rules
}

fn expand_token(token: &str, uri: &str, input: &str, output: &str, size: u32) -> String {
    let mut out = String::new();
    let mut chars = token.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '%' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('u') => out.push_str(uri),
            Some('i') => out.push_str(input),
            Some('o') => out.push_str(output),
            Some('s') => out.push_str(&size.to_string()),
            Some('%') => out.push('%'),
            Some(other) => {
                out.push('%');
                out.push(other);
            }
            None => out.push('%'),
        }
    }
    out
}

fn gnome_cache_buckets(size: u32) -> Vec<(&'static str, u32)> {
    if size >= 384 {
        vec![("x-large", 512), ("large", 256), ("normal", 128)]
    } else if size > 128 {
        vec![("large", 256), ("x-large", 512), ("normal", 128)]
    } else {
        vec![("normal", 128), ("large", 256), ("x-large", 512)]
    }
}

fn cached_thumb_valid(path: &Path, src_mtime: u64) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if meta.len() == 0 {
        return false;
    }
    let thumb_mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    thumb_mtime + 1 >= src_mtime
}

/// Procura (ou gera pelo thumbnailer do GNOME) a miniatura de qualquer arquivo
/// suportado pelos thumbnailers do sistema (imagens, vídeos, áudio, PDF, fontes…).
/// As miniaturas ficam no cache padrão do GNOME (`~/.cache/thumbnails/...`).
pub fn gnome_thumbnail(path: &Path, size: u32) -> Option<PathBuf> {
    if !path.is_file() {
        return None;
    }
    let uri = file_uri(path);
    let hash = md5_hex(uri.as_bytes());
    let src_mtime = util::mtime_secs(path);
    let root = gnome_thumbnail_root();
    let buckets = gnome_cache_buckets(size);
    for (subdir, _) in &buckets {
        let cached = root.join(subdir).join(format!("{hash}.png"));
        if cached_thumb_valid(&cached, src_mtime) {
            return Some(cached);
        }
    }

    let name = path.file_name()?.to_string_lossy().to_string();
    let (_, ext) = util::split_name(&name);
    let mime = files::mime_for(&ext, false);
    if mime == "application/octet-stream" {
        return None;
    }
    let rules = THUMBNAILERS.get_or_init(load_thumbnailers);
    let rule = rules
        .iter()
        .find(|r| r.mimes.iter().any(|m| m == &mime))?
        .clone();

    let (subdir, gen_size) = buckets[0];
    let dir = root.join(subdir);
    util::ensure_dir(&dir).ok()?;
    let final_path = dir.join(format!("{hash}.png"));
    let seq = THUMB_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = dir.join(format!(".{hash}-{}-{seq}.tmp.png", std::process::id()));
    let input = path.to_string_lossy().to_string();
    let output = tmp.to_string_lossy().to_string();
    let program = expand_token(&rule.exec[0], &uri, &input, &output, gen_size);
    let args: Vec<String> = rule.exec[1..]
        .iter()
        .map(|a| expand_token(a, &uri, &input, &output, gen_size))
        .collect();
    let status = Command::new(&program)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .ok()?;
    if !status.success() {
        let _ = fs::remove_file(&tmp);
        return None;
    }
    let ok = fs::metadata(&tmp).map(|m| m.len() > 0).unwrap_or(false);
    if !ok {
        let _ = fs::remove_file(&tmp);
        return None;
    }
    if fs::rename(&tmp, &final_path).is_err() {
        let _ = fs::remove_file(&tmp);
        if !final_path.exists() {
            return None;
        }
    }
    Some(final_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn md5_known_vectors() {
        assert_eq!(md5_hex(b""), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(md5_hex(b"abc"), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(
            md5_hex(b"file:///home/unity/Downloads/wpcore-project/RUST/assets/logo.svg"),
            "96b0d800baba8d67bd54e56f9f5952ad"
        );
    }
}
