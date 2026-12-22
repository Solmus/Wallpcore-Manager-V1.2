//! Planos de conversão de áudio/vídeo (executados pelo ffmpeg na camada app,
//! que acompanha o progresso de cada job).

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::util;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ConvertPlan {
    pub program: String,
    pub args: Vec<String>,
    pub output: String,
    pub output_name: String,
    pub total_seconds: f64,
}

pub fn audio_formats() -> serde_json::Value {
    serde_json::json!([
        {"id": "mp3", "label": "MP3", "codec": "libmp3lame", "lossless": false},
        {"id": "aac", "label": "AAC (M4A)", "codec": "aac", "lossless": false},
        {"id": "flac", "label": "FLAC", "codec": "flac", "lossless": true},
        {"id": "wav", "label": "WAV", "codec": "pcm_s16le", "lossless": true},
        {"id": "ogg", "label": "OGG Vorbis", "codec": "libvorbis", "lossless": false},
        {"id": "opus", "label": "OPUS", "codec": "libopus", "lossless": false},
    ])
}

pub fn video_formats() -> serde_json::Value {
    serde_json::json!([
        {"id": "mp4", "label": "MP4 (H.264/AAC)", "video": "libx264", "audio": "aac"},
        {"id": "mkv", "label": "MKV (H.264/AAC)", "video": "libx264", "audio": "aac"},
        {"id": "webm", "label": "WEBM (VP9/Opus)", "video": "libvpx-vp9", "audio": "libopus"},
        {"id": "avi", "label": "AVI (H.264/MP3)", "video": "libx264", "audio": "libmp3lame"},
    ])
}

fn duration_of(input: &Path) -> f64 {
    crate::media::probe(input).map(|i| i.duration).unwrap_or(0.0)
}

pub fn audio_plan(
    input: &Path,
    out_dir: &Path,
    format: &str,
    bitrate_kbps: u32,
) -> Result<ConvertPlan, String> {
    if util::which("ffmpeg").is_none() {
        return Err("ffmpeg não encontrado".into());
    }
    let (codec, ext) = match format {
        "mp3" => ("libmp3lame", "mp3"),
        "aac" => ("aac", "m4a"),
        "flac" => ("flac", "flac"),
        "wav" => ("pcm_s16le", "wav"),
        "ogg" => ("libvorbis", "ogg"),
        "opus" => ("libopus", "opus"),
        other => return Err(format!("formato de áudio desconhecido: {other}")),
    };
    let stem = util::split_name(&input.file_name().unwrap_or_default().to_string_lossy()).0;
    util::ensure_dir(out_dir).map_err(|e| e.to_string())?;
    let output = util::unique_path(out_dir, &stem, ext);
    let mut args = vec![
        "-y".to_string(),
        "-hide_banner".to_string(),
        "-nostdin".to_string(),
        "-i".to_string(),
        input.to_string_lossy().to_string(),
        "-vn".to_string(),
        "-c:a".to_string(),
        codec.to_string(),
        "-map_metadata".to_string(),
        "0".to_string(),
        "-progress".to_string(),
        "pipe:1".to_string(),
        "-nostats".to_string(),
    ];
    if !matches!(format, "flac" | "wav") {
        args.push("-b:a".to_string());
        args.push(format!("{bitrate_kbps}k"));
    }
    args.push(output.to_string_lossy().to_string());
    Ok(ConvertPlan {
        program: "ffmpeg".into(),
        args,
        output: output.to_string_lossy().to_string(),
        output_name: output
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string(),
        total_seconds: duration_of(input),
    })
}

pub struct VideoOptions<'a> {
    pub format: &'a str,
    pub mode: &'a str, // "vbr" (qualidade) ou "cbr" (bitrate)
    pub crf: u32,
    pub bitrate_kbps: u32,
    pub resolution: &'a str, // "" = original, "1920x1080", "1280x720"...
    pub audio_bitrate_kbps: u32,
    pub fps: u32, // 0 = original
}

pub fn video_plan(input: &Path, out_dir: &Path, opts: &VideoOptions) -> Result<ConvertPlan, String> {
    if util::which("ffmpeg").is_none() {
        return Err("ffmpeg não encontrado".into());
    }
    let (video_codec, audio_codec, ext) = match opts.format {
        "mp4" => ("libx264", "aac", "mp4"),
        "mkv" => ("libx264", "aac", "mkv"),
        "webm" => ("libvpx-vp9", "libopus", "webm"),
        "avi" => ("libx264", "libmp3lame", "avi"),
        other => return Err(format!("formato de vídeo desconhecido: {other}")),
    };
    let stem = util::split_name(&input.file_name().unwrap_or_default().to_string_lossy()).0;
    util::ensure_dir(out_dir).map_err(|e| e.to_string())?;
    let output = util::unique_path(out_dir, &stem, ext);
    let mut args: Vec<String> = vec![
        "-y".into(),
        "-hide_banner".into(),
        "-nostdin".into(),
        "-i".into(),
        input.to_string_lossy().to_string(),
        "-c:v".into(),
        video_codec.into(),
        "-c:a".into(),
        audio_codec.into(),
        "-b:a".into(),
        format!("{}k", opts.audio_bitrate_kbps),
        "-map_metadata".into(),
        "0".into(),
    ];
    if opts.resolution != "" && opts.resolution != "original" {
        if let Some((w, h)) = opts.resolution.split_once('x') {
            // -2 mantém a proporção e garante dimensão par para o H.264.
            args.push("-vf".into());
            args.push(format!("scale={w}:{h}:force_original_aspect_ratio=decrease"));
        }
    }
    if opts.fps > 0 {
        args.push("-r".into());
        args.push(opts.fps.to_string());
    }
    if opts.mode == "cbr" {
        let k = opts.bitrate_kbps.max(200);
        args.push("-b:v".into());
        args.push(format!("{k}k"));
        args.push("-minrate".into());
        args.push(format!("{k}k"));
        args.push("-maxrate".into());
        args.push(format!("{k}k"));
        args.push("-bufsize".into());
        args.push(format!("{}k", k * 2));
    } else if opts.format == "webm" {
        args.push("-crf".into());
        args.push(opts.crf.to_string());
        args.push("-b:v".into());
        args.push("0".into());
    } else {
        args.push("-crf".into());
        args.push(opts.crf.to_string());
        args.push("-preset".into());
        args.push("medium".into());
    }
    args.push("-progress".into());
    args.push("pipe:1".into());
    args.push("-nostats".into());
    args.push(output.to_string_lossy().to_string());
    Ok(ConvertPlan {
        program: "ffmpeg".into(),
        args,
        output: output.to_string_lossy().to_string(),
        output_name: output
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string(),
        total_seconds: duration_of(input),
    })
}

/// Interpreta uma linha de `-progress pipe:1` e devolve o instante atual (s).
pub fn parse_progress(line: &str) -> Option<f64> {
    let (key, value) = line.split_once('=')?;
    match key.trim() {
        "out_time_us" | "out_time_ms" => value.trim().parse::<f64>().ok().map(|v| v / 1_000_000.0),
        "out_time" => {
            let parts: Vec<&str> = value.trim().split(':').collect();
            if parts.len() == 3 {
                let h: f64 = parts[0].parse().ok()?;
                let m: f64 = parts[1].parse().ok()?;
                let s: f64 = parts[2].parse().ok()?;
                Some(h * 3600.0 + m * 60.0 + s)
            } else {
                None
            }
        }
        _ => None,
    }
}

pub fn default_output_dir(input: &Path) -> PathBuf {
    input.parent().unwrap_or_else(|| Path::new("/")).to_path_buf()
}
