# Arquitetura — Wallpcore Manager V1.4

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
│      ├── GET /theme-icon?name=&size=   ícones do tema do GNOME (cache + fallback SVG)  │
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
| `settings.rs` | Esquema de configurações persistido em JSON (tema, escala, painéis, colunas, ordenação, atalhos, overlays de ícone/rótulo, janela translúcida/opacidade/blur/raio, ícones do sistema, aceleração de hardware, bateria, monitores, peers, conversão) + `should_pause(...)`; pastas padrão lidas de `user-dirs.dirs` |
| `wallpaper.rs` | Integração GNOME: `gsettings` (imagem), instalação/ativação automática da extensão `wpcore-video@wpcore` v9 (primeiro boot: `gnome-extensions enable` + gsettings direto em `enabled-extensions`/`disabled-extensions`), escrita de `manager.json` + D-Bus `SetManagerBlur` (blur da janela), detecção de versão em execução (`GetStatus.version`), validação de vídeo com `ffprobe`, chamadas D-Bus `org.gnome.Wpcore.Wallpaper`, gestão do processo `mpv` (hwdec, escala, monitores, pausa, áudio, moldura de vídeo) |
| `gnome.rs` | Tema GNOME: tema de ícones/GTK, esquema de cor, cor de destaque, fonte, pastas XDG localizadas (`user-dirs.dirs`), detecção de extensões (`wpcore`, `blur-my-shell`) e resolução de ícones freedesktop do tema instalado (`index.theme`, herança, cache em memória) usada por `/theme-icon` e `gnome.detect` |
| `storage.rs` | Montagens/volumes (`lsblk`), tipo de disco (NVMe, SSD, HD, USB, sdcard), espaço livre/ocupado, locais do usuário; dispositivos portáteis MTP/PTP/AFC via `gio mount -li`, montagens `gvfs` e fallback por sysfs USB (smartphones/câmeras/iPhone), além de `mount_uri` para montar sob demanda |
| `trash.rs` | Lixeira FreeDesktop (`~/.local/share/Trash`), listar, restaurar, excluir permanentemente, esvaziar, informações |
| `media.rs` | `ffprobe` (resolução, duração, bitrate, codecs), miniaturas via `ffmpeg` + cache, captura de frame |
| `convert.rs` | Conversão áudio (mp3/aac/flac + qualidade) e vídeo (mp4/mkv/webm/avi + VBR/CRF ou CBR + resolução), extração de áudio |
| `archive.rs` | Detecção de formatos, compactar (zip/7z/tar/gz/rar quando disponível), extrair aqui/para pasta |
| `apps.rs` | Varredura de pacotes `.deb`/`.sh` instaláveis, detecção de já instalados, instalação |
| `monitors.rs` | Monitores (via GDK/DRM/sysfs) e workspaces GNOME |
| `net.rs` | Identidade do peer, descoberta UDP broadcast, pareamento (código/senha), cliente HTTP para peers, registro de peers, cálculo SHA-256, transferências |
| `update.rs` | Atualizações via GitHub Releases (`Solmus/Wallpcore-Manager`): consulta `/releases/latest` com `curl`/`wget`, compara versões semânticas com `APP_VERSION`, seleciona o asset `.deb` (ou AppImage), extrai o SHA-256 do `digest` e baixa o arquivo com callback de progresso, retry e verificação de tamanho/SHA-256 |
| `util.rs` | Helpers (which, cache/config dirs, tamanho humano, mtime, sanitização de nomes) |

### `wpcore-manager`
- `main.rs`: inicialização (bridge + descoberta + extensão GNOME + sincronização do
  `manager.json` de aparência da janela + janela Tauri transparente ou
  `--bridge-only`/`--headless`), CLI (`--port`, `--token`).
- `state.rs`: `AppState` compartilhado (token, porta, settings, jobs, peers, discovery,
  `updater` com o progresso do download/instalação da atualização).
- `server.rs`: rotas axum (estáticos, thumbnails, `/theme-icon`, streaming de arquivo, P2P).
- `rpc.rs`: dispatcher JSON-RPC-like com ~70 métodos (`app.info`, `settings.get/patch`,
  `dir.*`, `file.*`, `trash.*`, `storages.list`, `places.list`, `storage.mount`, `network.*`, `wallpaper.*`,
  `preview.probe`, `preview.capture`, `convert.*`, `archive.*`, `apps.*`, `jobs.*`,
  `shortcuts.save`, `template.export/import`, `backup.*`, `monitors.list`,
  `workspaces.list`, `env.detect`, `gnome.detect`, `battery.status`, `system.launch`, …).
  Atualizações: `update.check` (força ou respeita `updateIntervalDays`/`updatePaused`/
  `updateDisabled`/`updateLastCheck`), `update.status`, `update.download` (baixa para
  `~/.cache/wpcore-manager/updates/` e atualiza o progresso 0–100%) e `update.install`
  (`pkexec apt-get install -y` ou `pkexec dpkg -i`); `app.relaunch` reinicia o app.
  `settings.patch`/`settings.reset` sincronizam o blur da janela quando os campos visuais mudam.

## Interface (`crates/wpcore-manager/ui`)

- `index.html` — esqueleto (menubar, painel esquerdo, conteúdo com abas/grade, painel
  direito, barra de status, modais, menu de contexto).
- `styles.css` — tokens de tema (incluindo `--head-h` para alinhar as divisórias das abas aos
  painéis, e `--win-alpha`/variáveis `rgba` para a janela translúcida), layout, componentes,
  estilos V1.4 (prévia/tela cheia), `content-visibility` nos cartões.
- `icons.js` — 108 ícones SVG minimalistas (stroke 1.85) + helper `ic(name)`, usados como
  fallback; nomes personalizáveis por configuração (`iconOverrides` / `labelOverrides`).
- `app.js` — IIFE único em JS puro (sem build/npm), estado `U` e renderização imperativa.
  Inclui: menus/dropdowns, painel esquerdo, abas/grade/lista, barra de endereço com
  breadcrumb clicável e edição inline (clique após o último segmento ativa o campo;
  Backspace/Ctrl+C/Ctrl+V nativos; Enter valida via `dir.list` e navega; Esc/blur cancela),
  prévia de mídia, conversão,
  contexto, rede, tutoriais passo a passo de FTP/SMB/WebDAV/par, diálogos (incluindo
  *Aparência da janela*: transparência/opacidade/blur/raio/ícones do sistema), atalhos,
  renderização de ícones do tema GNOME (`/theme-icon` com fallback SVG), polling automático
  de armazenamentos MTP/USB (10 s + foco/visibilidade), rede (8 s), pausa (20 s) e timers.
- `logo.svg` — logotipo/ícone vetorial.

A UI é servida pelo bridge e também embutida no binário; não há bundler.

## Segurança

- O bridge escuta apenas em `127.0.0.1` e exige `token` (query ou header `X-Wpcore-Token`)
  em todas as rotas RPC/arquivo/miniatura/ícone do tema. O token é aleatório por execução
  (ou `--token`). `/theme-icon` aceita apenas nomes freedesktop simples (sem caminho).
- `system.launch` usa allow-list de binários.
- P2P: cada peer tem token próprio; pareamento opcional por senha; permissão leitura/escrita
  por peer. Sem TLS — apropriado para LAN confiável. A instância nunca pareia consigo mesma
  (checagem por `instance_id`/`peer_id`/porta).
- `--bridge-only` serve somente em loopback.

## Fluxo de wallpaper de vídeo

1. UI chama `wallpaper.apply` com o caminho do vídeo e opções (escala, monitores, hwdec, áudio).
   O Rust valida o arquivo com `ffprobe` (`media::probe`) e recusa vídeos sem faixa de vídeo
   válida antes de iniciar o player.
2. No boot do binário (`main.rs`), `wallpaper::install_video_support` copia os arquivos
   embutidos para `~/.local/share/gnome-shell/extensions/wpcore-video@wpcore`, ativa a
   extensão (`gnome-extensions enable` + fallback direto em gsettings, removendo de
   `disabled-extensions` e reabilitando extensões de usuário se preciso) e registra o
   resultado em `support-manifest.json` (exposto por `wallpaper.supportInfo`). Em
   `firstRun`, a UI mostra um toast com a mensagem (incluindo o aviso de logout/login no
   GNOME 50/Wayland, que não carrega extensões novas no meio da sessão).
3. A extensão v9 inicia/ajusta o processo `mpv` (janela filha posicionada atrás dos ícones
   via Clutter/Cogl com `Clutter.Clone`), aplica `hwdec` conforme aceleração escolhida
   (`auto-safe`, `nvdec`, `vaapi`, `no`/`GPU=0`). Ao parar/trocar o vídeo ou em `end-file`
   de erro, ela apenas desconecta sinais e solta as referências da janela (`_forgetWindow`),
   sem reparentar/restaurar um `MetaWindowActor` que pode já ter sido descartado pelo Mutter.
   A v9 também monitora/insere um `Clutter.Clone` do fundo com `Shell.BlurEffect` atrás da
   janela `Wallpcore Manager` (config em `manager.json` + método D-Bus `SetManagerBlur`),
   removendo-o ao fechar a janela ou desabilitar a extensão.
4. `wallpaper.status` consulta D-Bus/processo (incluindo `GetStatus().version`, usado para
   exigir a v9 após atualização); pausas automáticas são decididas por `should_pause(...)`
   (bateria abaixo do limite, tela cheia/maximizado).

## Nuvem (rclone + gvfs/GOA)

- `crates/wpcore-core/src/cloud.rs` combina contas do GNOME Online Accounts/gvfs (quando o
  esquema `Files` está disponível) com o rclone como backend real para Google Drive, OneDrive,
  Dropbox, Nextcloud/ownCloud e WebDAV.
- Binário do rclone: `WPCORE_RCLONE` (testes), `rclone` ao lado do executável
  (`/opt/wallpcore-manager/rclone` no `.deb`) e por fim `PATH`.
- OAuth (`cloud.oauthStart/Status/Cancel/Open`): executa
  `rclone authorize <tipo> --auth-no-open-browser`, detecta a URL local de retorno, abre no
  navegador (`xdg-open`; desativável com `WPCORE_CLOUD_NO_BROWSER=1`), extrai o token JSON e
  cria o remoto com `rclone config create --non-interactive`. Cancelar encerra o processo sem
  deixar remoto na configuração.
- Nextcloud/WebDAV (`cloud.addWebdav`): `rclone config create --obscure` com a senha ofuscada;
  Nextcloud completa `/remote.php/dav/files/<usuário>/`; a conexão é validada com `rclone lsd`
  e o remoto é removido se falhar.
- Montagens: `rclone mount --daemon --vfs-cache-mode writes` em
  `/run/user/<uid>/wpcore-manager/cloud/<slug>-<hash>` (`WPCORE_CLOUD_MOUNT_ROOT` nos testes);
  a UI navega pela pasta montada com os mesmos RPCs de arquivos. Ao encerrar o app,
  `cloud::shutdown_mounts()` desmonta as montagens rclone gerenciadas. Metadados amigáveis
  (rótulo/e-mail/provedor) ficam em `~/.config/wpcore-manager/cloud.json`; a configuração do
  rclone permanece em `~/.config/rclone/rclone.conf` (overrides `WPCORE_RCLONE_CONFIG`/`RCLONE_CONFIG`).

## P2P (rede local)

- Descoberta: `Discovery` (thread UDP broadcast) anuncia `{id, name, port, passwordRequired,
  allowWrite}` e recebe anúncios de outras instâncias.
- Pareamento: `network.addManual` (host/porta/IP ou URI `wpcore://`), `network.pair`
  (senha opcional), permissões por peer (`read`/`write`).
- Transferência: rotas `/peer/list`, `/peer/download`, `/peer/upload`, `/peer/mkdir` no
  servidor de cada instância; o cliente usa `reqwest`/hyper com token do peer.
- O mesmo binário atua como cliente e servidor simultaneamente.

## Empacotamento e assinatura

- `packaging/build-deb.sh` compila release, monta a árvore Debian em diretório temporário
  (incluindo o rclone embutido em `/opt/wallpcore-manager/rclone` e o respectivo copyright),
  gera `dist/wallpcore-manager_1.4.0_amd64.deb`, assina com GPG (`.asc`), exporta a chave
  pública para `keys/` e gera `dist/SHA256SUMS` + `.asc`. O `.deb` usa as bibliotecas
  compartilhadas do sistema declaradas em `Depends` (não empacota `.so`) e seus scripts
  `postinst`/`postrm` apenas atualizam caches de menu/ícones — nunca removem/alteram
  bibliotecas do sistema nem interferem na conta/shell do usuário.
- `packaging/build-appimage.sh` gera `dist/wallpcore-manager_1.4.0_x86_64.AppImage`
  autocontido (binário, rclone, WebKitGTK/processos auxiliares, glycin, GIO, gdk-pixbuf,
  GStreamer, GTK 3, schemas GSettings e bibliotecas de usuário), deixando de fora apenas
  glibc, libstdc++/libgcc_s e drivers de vídeo do sistema. O `AppRun` define o ambiente
  dentro do próprio AppDir, grava caches apenas em `~/.cache/wallpcore-manager/appimage` e
  não modifica bibliotecas, arquivos ou o shell do sistema.
- A extensão GNOME é instalada no primeiro uso por usuário (não requer root).
