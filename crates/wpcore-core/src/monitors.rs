//! Monitores e áreas de trabalho (Mutter via gdbus, com fallback).

use serde::Serialize;

use crate::util;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Monitor {
    pub index: i64,
    pub connector: String,
    pub label: String,
    pub width: u32,
    pub height: u32,
    pub x: i64,
    pub y: i64,
    pub scale: f64,
    pub primary: bool,
}

pub fn list_monitors() -> Vec<Monitor> {
    let mut monitors = parse_mutter_state().unwrap_or_default();
    if monitors.is_empty() {
        monitors = parse_monitors_xml();
    }
    if monitors.is_empty() {
        monitors.push(Monitor {
            index: 0,
            connector: "monitor-0".into(),
            label: "Monitor principal".into(),
            width: 1920,
            height: 1080,
            x: 0,
            y: 0,
            scale: 1.0,
            primary: true,
        });
    }
    monitors
}

fn parse_mutter_state() -> Option<Vec<Monitor>> {
    let out = util::run(
        "gdbus",
        &[
            "call",
            "--session",
            "--dest",
            "org.gnome.Mutter.DisplayConfig",
            "--object-path",
            "/org/gnome/Mutter/DisplayConfig",
            "--method",
            "org.gnome.Mutter.DisplayConfig.GetCurrentState",
        ],
    )
    .ok()?;
    let physical = parse_physical(&out);
    let mut monitors = Vec::new();
    let mut search_from = 0usize;
    while let Some(pos) = out[search_from..].find("[(") {
        let start = search_from + pos;
        search_from = start + 2;
        let slice = &out[start..];
        let Some((x, y, scale, primary, connector, consumed)) = parse_logical(slice) else {
            continue;
        };
        if connector.is_empty() {
            continue;
        }
        if monitors.iter().any(|m: &Monitor| m.connector == connector) {
            continue;
        }
        let (width, height) = physical
            .iter()
            .find(|(c, _, _)| c == &connector)
            .map(|(_, w, h)| (*w, *h))
            .unwrap_or((0, 0));
        monitors.push(Monitor {
            index: monitors.len() as i64,
            connector: connector.clone(),
            label: format!("{connector} · {width}×{height}"),
            width,
            height,
            x,
            y,
            scale,
            primary,
        });
        search_from = start + consumed.max(1);
    }
    if monitors.is_empty() {
        None
    } else {
        Some(monitors)
    }
}

/// Lê os monitores físicos e a resolução atual de cada um.
fn parse_physical(text: &str) -> Vec<(String, u32, u32)> {
    let mut out = Vec::new();
    let mut from = 0usize;
    while let Some(pos) = text[from..].find("(('") {
        let start = from + pos + 3;
        let rest = &text[start..];
        let Some(end) = rest.find('\'') else { break };
        let connector = rest[..end].to_string();
        // Limite do bloco deste monitor: próximo "(('" ou fim.
        let block_end = text[start..]
            .find("(('")
            .map(|p| start + p)
            .unwrap_or(text.len());
        let block = &text[start..block_end];
        let (mut w, mut h) = (0u32, 0u32);
        // O modo atual é o que contém 'is-current'.
        if let Some(cur) = block.find("is-current") {
            let before = &block[..cur];
            if let Some(q) = before.rfind("('") {
                let id = &before[q + 2..];
                if let Some(close) = id.find('\'') {
                    let id = &id[..close];
                    if let Some((ww, hh)) = id.split_once('x') {
                        w = ww.parse().unwrap_or(0);
                        h = hh.split('@').next().unwrap_or("").parse().unwrap_or(0);
                    }
                }
            }
        }
        out.push((connector, w, h));
        from = start;
    }
    out
}

/// `[(x, y, scale, uint32 transform, primary, [('CONNECTOR', ...`
fn parse_logical(slice: &str) -> Option<(i64, i64, f64, bool, String, usize)> {
    let mut rest = slice.strip_prefix("[(")?;
    let mut consumed = 2;
    let x = parse_number_i64(rest)?;
    rest = skip_num(rest);
    rest = rest.strip_prefix(", ")?;
    let y = parse_number_i64(rest)?;
    rest = skip_num(rest);
    rest = rest.strip_prefix(", ")?;
    let scale = parse_number_f64(rest)?;
    rest = skip_num(rest);
    rest = rest.strip_prefix(", uint32 ")?;
    let _transform = parse_number_i64(rest)?;
    rest = skip_num(rest);
    rest = rest.strip_prefix(", ")?;
    let primary = rest.starts_with("true");
    rest = rest.strip_prefix(if primary { "true" } else { "false" })?;
    rest = rest.strip_prefix(", [('")?;
    let end = rest.find('\'')?;
    let connector = rest[..end].to_string();
    consumed += (slice.len() - rest.len()) + end;
    Some((x, y, scale, primary, connector, consumed))
}

fn parse_number_i64(s: &str) -> Option<i64> {
    let end = s
        .find(|c: char| !(c.is_ascii_digit() || c == '-' || c == '+'))
        .unwrap_or(s.len());
    s[..end].parse().ok()
}

fn parse_number_f64(s: &str) -> Option<f64> {
    let end = s
        .find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-' || c == '+'))
        .unwrap_or(s.len());
    s[..end].parse().ok()
}

fn skip_num(s: &str) -> &str {
    let end = s
        .find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-' || c == '+'))
        .unwrap_or(s.len());
    &s[end..]
}

fn parse_monitors_xml() -> Vec<Monitor> {
    let path = util::home().join(".config/monitors.xml");
    let Ok(text) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut from = 0usize;
    while let Some(pos) = text[from..].find("<connector>") {
        let start = from + pos + "<connector>".len();
        let Some(end) = text[start..].find("</connector>") else {
            break;
        };
        let connector = text[start..start + end].trim().to_string();
        let block_start = text[..start].rfind("<monitor ").unwrap_or(0);
        let block_end = text[start..]
            .find("</monitor>")
            .map(|p| start + p)
            .unwrap_or(text.len());
        let block = &text[block_start..block_end];
        let width = tag_number(block, "width").unwrap_or(0) as u32;
        let height = tag_number(block, "height").unwrap_or(0) as u32;
        let x = tag_number(block, "x").unwrap_or(0);
        let y = tag_number(block, "y").unwrap_or(0);
        let scale = tag_number(block, "scale").unwrap_or(1) as f64;
        out.push(Monitor {
            index: out.len() as i64,
            connector: connector.clone(),
            label: format!("{connector} · {width}×{height}"),
            width,
            height,
            x,
            y,
            scale,
            primary: block.contains("<primary>true</primary>"),
        });
        from = start + end;
    }
    out
}

fn tag_number(block: &str, tag: &str) -> Option<i64> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = block.find(&open)? + open.len();
    let end = block[start..].find(&close)?;
    block[start..start + end].trim().parse().ok()
}

pub fn list_workspaces() -> serde_json::Value {
    let names = util::run(
        "gsettings",
        &["get", "org.gnome.desktop.wm.preferences", "workspace-names"],
    )
    .unwrap_or_default();
    let dynamic = util::run(
        "gsettings",
        &["get", "org.gnome.mutter", "dynamic-workspaces"],
    )
    .unwrap_or_default();
    serde_json::json!({
        "names": names,
        "dynamic": dynamic.trim() == "true",
        "note": "O GNOME aplica o mesmo papel de parede em todas as áreas de trabalho; a extensão de vídeo pode ser limitada por monitor."
    })
}
