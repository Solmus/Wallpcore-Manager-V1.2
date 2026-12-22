use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Instant;

use serde::Serialize;
use serde_json::Value;
use wpcore_core::net::{Discovery, Peer};
use wpcore_core::settings::Settings;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: u64,
    pub kind: String,
    pub label: String,
    pub input: String,
    pub output: String,
    pub status: String, // running | done | error
    pub progress: f64,
    pub message: String,
    pub started_at: u64,
}

pub struct AppState {
    pub token: String,
    pub port: u16,
    pub settings: Mutex<Settings>,
    pub jobs: Mutex<Vec<Job>>,
    pub next_job: Mutex<u64>,
    pub discovery: Mutex<Discovery>,
    pub manual_peers: Mutex<Vec<Peer>>,
    pub peer_passwords: Mutex<HashMap<String, String>>,
    pub started: Instant,
    /// Quando definido, os downloads/sincronizações ficam disponíveis só em memória.
    pub clipboard: Mutex<Vec<Value>>,
    /// Resultado da instalação/ativação da extensão de vídeo no boot do app.
    pub support_info: Mutex<Value>,
}

impl AppState {
    pub fn new(token: String, port: u16, settings: Settings, discovery: Discovery) -> Self {
        Self {
            token,
            port,
            settings: Mutex::new(settings),
            jobs: Mutex::new(Vec::new()),
            next_job: Mutex::new(1),
            discovery: Mutex::new(discovery),
            manual_peers: Mutex::new(Vec::new()),
            peer_passwords: Mutex::new(HashMap::new()),
            started: Instant::now(),
            clipboard: Mutex::new(Vec::new()),
            support_info: Mutex::new(Value::Null),
        }
    }

    pub fn new_job_id(&self) -> u64 {
        let mut next = self.next_job.lock().unwrap();
        let id = *next;
        *next += 1;
        id
    }
}
