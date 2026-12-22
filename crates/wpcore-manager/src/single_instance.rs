//! Instância única do Wallpcore Manager.
//!
//! A primeira execução cria um socket Unix abstrato (Linux) exclusivo do usuário.
//! Se o usuário abrir o app novamente (atalho Super+E, clique no ícone, etc.), a
//! nova execução apenas pede à instância já aberta que mostre/focalize a janela
//! e encerra imediatamente — sem criar outra janela nem duplicar o consumo de
//! memória (mpv, WebKitGTK, descoberta P2P, etc.).

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use tauri::Manager;

static APP_HANDLE: OnceLock<Mutex<Option<tauri::AppHandle>>> = OnceLock::new();
static PENDING_SHOW: AtomicBool = AtomicBool::new(false);

fn app_handle_slot() -> &'static Mutex<Option<tauri::AppHandle>> {
    APP_HANDLE.get_or_init(|| Mutex::new(None))
}

fn socket_name() -> String {
    format!("wallpcore-manager-{}-single-v1", wpcore_core::util::uid())
}

#[cfg(target_os = "linux")]
fn abstract_addr() -> std::io::Result<std::os::unix::net::SocketAddr> {
    use std::os::linux::net::SocketAddrExt;
    std::os::unix::net::SocketAddr::from_abstract_name(socket_name().as_bytes())
}

#[cfg(target_os = "linux")]
fn notify_running_instance() -> bool {
    use std::os::unix::net::UnixStream;
    let Ok(addr) = abstract_addr() else {
        return false;
    };
    for _ in 0..8 {
        if let Ok(mut stream) = UnixStream::connect_addr(&addr) {
            let _ = stream.set_read_timeout(Some(Duration::from_millis(600)));
            let _ = stream.write_all(b"SHOW\n");
            let _ = stream.flush();
            let mut ack = [0u8; 8];
            let _ = stream.read(&mut ack);
            return true;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    false
}

/// Tenta adquirir a instância única.
///
/// - `Ok(Some(listener))`: esta é a primeira instância; mantenha o listener vivo
///   (use [`install_listener`]).
/// - `Ok(None)`: já existe uma instância aberta; ela foi notificada para aparecer.
/// - `Err(msg)`: falha inesperada ao criar o socket (o app pode seguir sem lock).
#[cfg(target_os = "linux")]
pub fn acquire() -> Result<Option<std::os::unix::net::UnixListener>, String> {
    use std::io::ErrorKind;
    use std::os::unix::net::UnixListener;

    let addr = abstract_addr().map_err(|e| format!("socket de instância única: {e}"))?;
    match UnixListener::bind_addr(&addr) {
        Ok(listener) => Ok(Some(listener)),
        Err(e) if e.kind() == ErrorKind::AddrInUse => {
            if notify_running_instance() {
                Ok(None)
            } else {
                // Instância anterior pode estar encerrando; tenta assumir o socket.
                let mut last = e;
                for _ in 0..10 {
                    std::thread::sleep(Duration::from_millis(60));
                    match UnixListener::bind_addr(&addr) {
                        Ok(listener) => return Ok(Some(listener)),
                        Err(err) => {
                            if notify_running_instance() {
                                return Ok(None);
                            }
                            last = err;
                        }
                    }
                }
                Err(format!("socket de instância única ocupado: {last}"))
            }
        }
        Err(e) => Err(format!("socket de instância única: {e}")),
    }
}

#[cfg(not(target_os = "linux"))]
pub fn acquire() -> Result<Option<std::os::unix::net::UnixListener>, String> {
    Ok(None)
}

fn show_main_window(handle: &tauri::AppHandle) {
    if let Some(window) = handle.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn request_show() {
    let handle = app_handle_slot().lock().ok().and_then(|g| g.clone());
    if let Some(handle) = handle {
        show_main_window(&handle);
    } else {
        PENDING_SHOW.store(true, Ordering::SeqCst);
    }
}

/// Registra o handle da janela principal (chamado no setup do Tauri).
pub fn set_app_handle(handle: tauri::AppHandle) {
    if let Ok(mut slot) = app_handle_slot().lock() {
        *slot = Some(handle.clone());
    }
    if PENDING_SHOW.swap(false, Ordering::SeqCst) {
        show_main_window(&handle);
    }
}

/// Fica ouvindo pedidos de "mostrar janela" de novas execuções.
#[cfg(target_os = "linux")]
pub fn install_listener(listener: std::os::unix::net::UnixListener) {
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let _ = stream.set_read_timeout(Some(Duration::from_millis(300)));
            let mut buf = [0u8; 32];
            let read = stream.read(&mut buf).unwrap_or(0);
            let request = String::from_utf8_lossy(&buf[..read]);
            if request.trim().eq_ignore_ascii_case("SHOW") || read == 0 {
                request_show();
            }
            let _ = stream.write_all(b"OK\n");
            let _ = stream.flush();
        }
    });
}

#[cfg(not(target_os = "linux"))]
pub fn install_listener(_listener: std::os::unix::net::UnixListener) {}
