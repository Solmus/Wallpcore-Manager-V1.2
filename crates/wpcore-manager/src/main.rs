#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! Wallpcore Manager V1.2 — binário principal.
//!
//! Sobe um bridge HTTP local (127.0.0.1, token aleatório) que serve a interface
//! embutida e a API RPC do motor (`wpcore-core`), além das rotas P2P de par.
//! A janela é uma WebView (Tauri/WebKitGTK). `--bridge-only` executa só o
//! bridge (útil para testes e integração).

mod rpc;
mod server;
mod single_instance;
mod state;

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use state::AppState;
use wpcore_core::net::Discovery;
use wpcore_core::settings as core_settings;
use wpcore_core::wallpaper;

pub const EXT_METADATA: &str = include_str!("../resources/extension/metadata.json");
pub const EXT_JS: &str = include_str!("../resources/extension/extension.js");

fn random_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let mut x = nanos ^ (pid << 64) ^ 0xa0761d6478bd642f;
    let mut out = String::new();
    for _ in 0..4 {
        x ^= x >> 33;
        x = x.wrapping_mul(0xff51afd7ed558ccd);
        x ^= x >> 29;
        out.push_str(&format!("{:08x}", (x & 0xffff_ffff) as u32));
    }
    out
}

fn arg_value(args: &[String], name: &str) -> Option<String> {
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1))
        .cloned()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let bridge_only = args.iter().any(|a| a == "--bridge-only");
    let fixed_port: Option<u16> = arg_value(&args, "--port").and_then(|p| p.parse().ok());
    let token = arg_value(&args, "--token").unwrap_or_else(random_token);
    let headless = bridge_only || args.iter().any(|a| a == "--headless");

    // Instância única: se já houver uma janela aberta, apenas mostra/focaliza a
    // existente e encerra esta execução (evita janelas sobrepostas e consumo extra).
    if !headless {
        match single_instance::acquire() {
            Ok(Some(listener)) => single_instance::install_listener(listener),
            Ok(None) => return,
            Err(e) => eprintln!("wallpcore-manager: aviso de instância única: {e}"),
        }
    }

    // Sobe o bridge local primeiro (o mesmo vale para janela e modo headless).
    let std_listener = match std::net::TcpListener::bind(("127.0.0.1", fixed_port.unwrap_or(0))) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("wallpcore-manager: não foi possível abrir o bridge local: {e}");
            std::process::exit(1);
        }
    };
    let _ = std_listener.set_nonblocking(true);
    let port = std_listener
        .local_addr()
        .map(|a| a.port())
        .unwrap_or(0);

    let settings = core_settings::load();
    let discovery = Discovery::new(
        &settings.peer.name,
        port,
        !settings.peer.password.is_empty(),
        settings.peer.allow_write,
        settings.peer.discover,
    );
    if let Err(e) = discovery.clone().start() {
        eprintln!("wallpcore-manager: descoberta P2P desativada: {e}");
    }
    let state = Arc::new(AppState::new(token.clone(), port, settings, discovery));

    let runtime = match tokio::runtime::Builder::new_multi_thread()
        // Bridge local leve: 2 workers bastam para HTTP/RPC; tarefas pesadas usam
        // o pool de bloqueio sob demanda, reduzindo threads e memória em repouso.
        .worker_threads(2)
        .max_blocking_threads(24)
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(e) => {
            eprintln!("wallpcore-manager: falha ao criar runtime tokio: {e}");
            std::process::exit(1);
        }
    };
    let listener = match runtime.block_on(async { tokio::net::TcpListener::from_std(std_listener) }) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("wallpcore-manager: falha ao registrar listener: {e}");
            std::process::exit(1);
        }
    };
    let router = server::router(state.clone());
    runtime.spawn(async move {
        if let Err(e) = axum::serve(listener, router).await {
            eprintln!("wallpcore-manager: bridge encerrado: {e}");
        }
    });

    // Primeiro boot/uso: instala e ativa automaticamente a extensão de vídeo do GNOME.
    let support = wallpaper::install_video_support(EXT_METADATA, EXT_JS);
    *state.support_info.lock().unwrap() = support.clone();
    {
        let current = state.settings.lock().unwrap();
        wallpaper::write_manager_visuals(
            current.window_transparent,
            current.window_blur,
            current.window_blur_radius,
            current.window_opacity,
        );
    }
    if std::env::var("WPCORE_BRIDGE_DEBUG").is_ok() {
        eprintln!("[wallpcore] suporte de vídeo: {support}");
    }

    let url = format!("http://127.0.0.1:{port}/?token={token}");
    println!("WPCORE_BRIDGE {url}");
    if headless {
        // Modo bridge: mantém o processo vivo até receber sinal.
        loop {
            std::thread::sleep(Duration::from_secs(3600));
        }
    }

    let context = tauri::generate_context!();
    let result = tauri::Builder::default()
        .setup(move |app| {
            let parsed = url
                .parse()
                .map_err(|e| -> Box<dyn std::error::Error> { format!("URL do bridge inválida: {e}").into() })?;
            let _window = tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::External(parsed))
                .title("Wallpcore Manager V1.2")
                .inner_size(1400.0, 880.0)
                .min_inner_size(960.0, 600.0)
                .transparent(true)
                .center()
                .build()
                .map_err(|e| -> Box<dyn std::error::Error> { format!("não foi possível abrir a janela: {e}").into() })?;
            single_instance::set_app_handle(app.handle().clone());
            Ok(())
        })
        .run(context);
    wpcore_core::cloud::shutdown_mounts();
    if let Err(e) = result {
        eprintln!("wallpcore-manager: erro na interface: {e}");
        std::process::exit(1);
    }
}
