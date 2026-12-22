# Arquitetura — Wallpcore Manager V1.2

## Visão geral

```
┌──────────────────────────── wpcore-manager (binário Rust) ───────────────────────────┐
│                                                                                       │
│  Tauri v2 / WebKitGTK (janela)                                                        │
│      │  carrega http://127.0.0.1:<porta>/?token=<token>                               │
│      ▼                                                                                │
│  UI embutida (index.html + styles.css + icons.js + app.js + logo.svg)                 │
│      │  fetch('/rpc?token=…', {method, params})   X-Wpcore-Token                      │
│      ▼                                                                                │
│  Bridge axum (127.0.0.1, porta aleatória ou --port)                                   │
│      ├── GET /, /app.js, /styles.css, /icons.js, /logo.svg  (include_str!/bytes!)     │
│      ├── GET /thumb?path=&size=        miniaturas (cache em disco)                     │
│      ├── GET /file?path=               streaming de mídia (Range)                      │
│      ├── POST /rpc?token=              dezenas de métodos RPC                                 │
│      └── Rotas P2P /peer/*             info, list, download, upload, mkdir (auth+token)│
│      │                                                                                │
│      ▼                                                                                │
│  State (Arc<AppState>)  ── settings, jobs, preview probe cache, peers, discovery      │
│      │                                                                                │
│      ▼                                                                                │
│  wpcore-core (biblioteca pura, testável sem GUI)                                      │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

## Crates

### `wpcore-core`
Motor sem dependência de UI:

| Módulo | Responsabilidade |
|---|---|
| `files.rs` | Listagem de diretórios, classificação por categoria/extensão (`images`, `videos`, `audio`, `documents`, `apps`), contagens, busca recursiva, propriedades, detecção de duplicatas, extensões de vídeo/imagem/áudio/documento |
| `settings.rs` | Esquema de configurações persistido em JSON (tema, escala, painéis, colunas, ordenação, atalhos, overlays de ícone/rótulo, aceleração de hardware, bateria, monitores, peers, conversão) + `should_pause(...)` |
| `wallpaper.rs` | Integração GNOME: `gsettings` (imagem), instalação/ativação automática da extensão `wpcore-video@wpcore` (primeiro boot: `gnome-extensions enable` + gsettings direto em `enabled-extensions`/`disabled-extensions`), chamadas D-Bus `org.gnome.Wpcore.Wallpaper`, gestão do processo `mpv` (hwdec, escala, monitores, pausa, áudio, moldura de vídeo) |
| `storage.rs` | Montagens/volumes (lsblk/findmnt/udev), tipo de disco (NVMe, SSD, HD, USB, sdcard), espaço livre/ocupado, locais do usuário |
| `trash.rs` | Lixeira FreeDesktop (`~/.local/share/Trash`), listar, restaurar, excluir permanentemente, esvaziar, informações |
| `media.rs` | `ffprobe` (resolução, duração, bitrate, codecs), miniaturas via `ffmpeg` + cache, captura de frame |
| `convert.rs` | Conversão áudio (mp3/aac/flac + qualidade) e vídeo (mp4/mkv/webm/avi + VBR/CRF ou CBR + resolução), extração de áudio |
| `archive.rs` | Detecção de formatos, compactar (zip/7z/tar/gz/rar quando disponível), extrair aqui/para pasta |
| `apps.rs` | Varredura de pacotes `.deb`/`.sh` instaláveis, detecção de já instalados, instalação |
| `monitors.rs` | Monitores (via GDK/DRM/sysfs) e workspaces GNOME |
| `net.rs` | Identidade do peer, descoberta UDP broadcast, pareamento (código/senha), cliente HTTP para peers, registro de peers, cálculo SHA-256, transferências |
| `util.rs` | Helpers (which, cache/config dirs, tamanho humano, mtime, sanitização de nomes) |

### `wpcore-manager`
- `main.rs`: inicialização (bridge + descoberta + extensão GNOME + janela Tauri ou
  `--bridge-only`/`--headless`), CLI (`--port`, `--token`).
- `state.rs`: `AppState` compartilhado (token, porta, settings, jobs, peers, discovery).
- `server.rs`: rotas axum (estáticos, thumbnails, streaming de arquivo, P2P).
- `rpc.rs`: dispatcher JSON-RPC-like com 68 métodos (`app.info`, `settings.get/patch`,
  `dir.*`, `file.*`, `trash.*`, `storages.list`, `places.list`, `network.*`, `wallpaper.*`,
  `preview.probe`, `preview.capture`, `convert.*`, `archive.*`, `apps.*`, `jobs.*`,
  `shortcuts.save`, `template.export/import`, `backup.*`, `monitors.list`,
  `workspaces.list`, `env.detect`, `battery.status`, `system.launch`, …).

## Interface (`crates/wpcore-manager/ui`)

- `index.html` — esqueleto (menubar, painel esquerdo, conteúdo com abas/grade, painel
  direito, barra de status, modais, menu de contexto).
- `styles.css` — tokens de tema, layout, componentes, estilos V1.2 (prévia/tela cheia).
- `icons.js` — 108 ícones SVG minimalistas (stroke 1.85) + helper `ic(name)`; nomes
  personalizáveis por configuração (`iconOverrides` / `labelOverrides`).
- `app.js` — IIFE único em JS puro (sem build/npm), estado `U` e renderização imperativa.
  Inclui: menus/dropdowns, painel esquerdo, abas/grade/lista, prévia de mídia, conversão,
  contexto, rede, diálogos, atalhos e timers.
- `logo.svg` — logotipo/ícone vetorial.

A UI é servida pelo bridge e também embutida no binário; não há bundler.

## Segurança

- O bridge escuta apenas em `127.0.0.1` e exige `token` (query ou header `X-Wpcore-Token`)
  em todas as rotas RPC/arquivo/miniatura. O token é aleatório por execução (ou `--token`).
- `system.launch` usa allow-list de binários.
- P2P: cada peer tem token próprio; pareamento opcional por senha; permissão leitura/escrita
  por peer. Sem TLS — apropriado para LAN confiável. A instância nunca pareia consigo mesma
  (checagem por `instance_id`/`peer_id`/porta).
- `--bridge-only` serve somente em loopback.

## Fluxo de wallpaper de vídeo

1. UI chama `wallpaper.apply` com o caminho do vídeo e opções (escala, monitores, hwdec, áudio).
2. No boot do binário (`main.rs`), `wallpaper::install_video_support` copia os arquivos
   embutidos para `~/.local/share/gnome-shell/extensions/wpcore-video@wpcore`, ativa a
   extensão (`gnome-extensions enable` + fallback direto em gsettings, removendo de
   `disabled-extensions` e reabilitando extensões de usuário se preciso) e registra o
   resultado em `support-manifest.json` (exposto por `wallpaper.supportInfo`). Em
   `firstRun`, a UI mostra um toast com a mensagem (incluindo o aviso de logout/login no
   GNOME 50/Wayland, que não carrega extensões novas no meio da sessão).
3. Inicia/ajusta o processo `mpv` (janela filha posicionada atrás dos ícones via X11/Wayland ou
   renderizada pela extensão com `Clutter`/`Cogl`), aplica `hwdec` conforme aceleração
   escolhida (`auto-safe`, `nvdec`, `vaapi`, `no`/`GPU=0`).
4. `wallpaper.status` consulta D-Bus/processo; pausas automáticas são decididas por
   `should_pause(...)` (bateria abaixo do limite, tela cheia/maximizado).

## P2P (rede local)

- Descoberta: `Discovery` (thread UDP broadcast) anuncia `{id, name, port, passwordRequired,
  allowWrite}` e recebe anúncios de outras instâncias.
- Pareamento: `network.addManual` (host/porta/IP ou URI `wpcore://`), `network.pair`
  (senha opcional), permissões por peer (`read`/`write`).
- Transferência: rotas `/peer/list`, `/peer/download`, `/peer/upload`, `/peer/mkdir` no
  servidor de cada instância; o cliente usa `reqwest`/hyper com token do peer.
- O mesmo binário atua como cliente e servidor simultaneamente.

## Empacotamento e assinatura

- `packaging/build-deb.sh` compila release, monta a árvore Debian em diretório temporário,
  gera `dist/wallpcore-manager_1.2.0_amd64.deb`, assina com GPG (`.asc`), exporta a chave
  pública para `keys/` e gera `dist/SHA256SUMS` + `.asc`.
- `postinst`/`postrm` atualizam caches de desktop e ícones.
- A extensão GNOME é instalada no primeiro uso por usuário (não requer root).
