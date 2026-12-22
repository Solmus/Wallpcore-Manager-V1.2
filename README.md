# Wallpcore Manager V1.2

Gerenciador de arquivos + wallpapers para Linux (GNOME), com motor próprio em **Rust**
(`wpcore-core`) e interface **Tauri v2 / WebKitGTK** embutida no binário.

> Sucessor do Wpcore Electron. A interface segue o visual do `Modelo Inspiração.html`
> (tema escuro, destaque vermelho, ícones SVG minimalistas).

## Recursos

### Gerenciador de arquivos
- Navegação por pastas com breadcrumb, pilha voltar/avançar, busca recursiva e filtro local.
- Abas acima da grade: **Imagens, Vídeos, Áudio, Documentos, Apps** e **Pasta atual**.
  - As abas agregam automaticamente os arquivos de **todas as pastas adicionadas** (sem
    precisar abrir cada pasta). Clique com o botão direito na aba ou no fundo da área de
    arquivos → **Mostrar por pastas** para agrupar por pasta adicionada.
  - A aba **Apps** lista somente `.deb` e `.sh` instaláveis e oculta os já instalados.
- Modos de exibição da grade: ícones + textos, somente ícones, somente textos; miniaturas,
  nomes, extensões, detalhes e diretório; zoom dos arquivos; ordenação por nome, tipo, data,
  resolução ou tamanho (asc/desc).
- **Painel esquerdo** (retrátil, `Alt+F`):
  - Armazenamentos (discos, NVMe, HD, SSD, USB, sdcard) com uso em tempo real;
  - **Lixeira** com menu de contexto completo (restaurar, esvaziar, excluir permanente…);
  - **Rede local** (dispositivo, FTP, SMB, WebDAV, criar conexão);
  - **Nuvem** (Google Drive, OneDrive etc. via gvfs/links);
  - Locais, pastas adicionadas e marcadores.
  - Ícones e rótulos personalizáveis (botão direito em qualquer seção/item).
- **Painel direito** (retrátil, `Alt+Y`), seções recolhíveis com chevron:
  - **Prévia**: play/pause/stop, mudo, volume, velocidade, resolução, bitrate, CBR/VBR,
    tela cheia interna (mantém controles, captura de tela, fecha com botão/ESC/`Alt+F4`);
  - **Arquivo**: nome, caminho e ações rápidas;
  - **Detalhes**: tamanho, tipo, datas, resolução, bitrate, duração, MIME;
  - **Aplicação**: monitores (todos ou um específico) e workspaces;
  - **Exibição**: automática, aleatória, alfabética e intervalo (slideshow);
  - **Converter**: ações rápidas; botão direito abre a janela completa com abas
    **Áudio** (mp3/aac/flac + qualidade) e **Vídeo** (mp4/mkv/webm/avi + qualidade, VBR/CBR,
    resolução, bitrate); acompanhe em **Tarefas**.
- **Menu de contexto**: aplicar como wallpaper, pré-visualizar em tela cheia, extrair áudio,
  converter vídeo, copiar/recortar/colar, duplicar, renomear, compartilhar (e-mail, Bluetooth,
  caminhos, link `file://`), compactar (zip/7z/tar/rar), extrair aqui/para…, mover para a
  lixeira, excluir permanentemente, propriedades, copiar caminho, abrir pasta.
- **Lixeira**: restaurar, excluir permanentemente, esvaziar, propriedades.
- **Monitoramento de tarefas** (conversões, compactações, cópias, downloads/rede).

### Wallpapers
- Imagem (gsettings GNOME) e **vídeo ao vivo** via extensão GNOME Shell `wpcore-video@wpcore`
  (**Wallpcore Video Background**, D-Bus `org.gnome.Wpcore.Wallpaper`) + `mpv` embutido como processo filho.
- A extensão é embutida no binário e instalada/atualizada em runtime em
  `~/.local/share/gnome-shell/extensions/wpcore-video@wpcore`.
- **Primeiro boot/uso**: ao abrir pela primeira vez, o app instala a extensão embutida e a
  **ativa automaticamente**: usa `gnome-extensions enable` e, como garantia (inclusive em
  boot sem sessão gráfica), grava direto em `org.gnome.shell enabled-extensions`, remove o
  UUID de `disabled-extensions` e reabilita extensões de usuário se estiverem desligadas.
  O resultado (`firstRun`, `enabled`, `enabledVia`, `requiresSessionRestart`) fica em
  `~/.local/share/wpcore/video-support/support-manifest.json`, na RPC
  `wallpaper.supportInfo` e é avisado por toast na interface. No GNOME 50/Wayland a sessão
  atual não registra extensões criadas depois do login: o app avisa para sair e entrar de
  novo na sessão, e a extensão já fica ativa no próximo login.
- **Aceleração de hardware**: Automático, NVIDIA, VA-API, ou CPU (força `GPU=0`/`hwdec=no`).
- **Limite de bateria**: pausa o vídeo abaixo do percentual configurado; pausa em tela cheia
  e/ou maximizado; comportamento configurável.
- Wallpaper por monitor (o GNOME aplica o mesmo papel a todos os workspaces).

### Rede local P2P (aplicativo único com os dois papéis)
- Cada instância é cliente e servidor ao mesmo tempo (bridge HTTP local + porta P2P +
  descoberta UDP broadcast na LAN).
- Descobre e pareia peers por rede local, IP manual, URI `wpcore://`, FTP ou SMB;
  nunca conecta a si mesma; sincronização automática opcional.
- Senha opcional por peer; permissão de leitura/escrita por peer.
- Navegação remota, envio/recebimento de arquivos, criação de pastas e jobs com progresso.
- Cliente/servidor APK: previsto para versão futura (não implementado).

### Interface e atalhos
- Barra de menus:
  - Esquerda → direita: ícone do app · **Arquivo** · **Editar** · **Exibir** ·
    **Configurações**.
  - Direita ← esquerda: **Ajuda**, zoom dos arquivos, escala da interface, tema,
    ordenar por, modo de exibição e busca.
- **Atalhos**: `Alt+F` painel esquerdo, `Alt+Y` painel direito, `Alt+M` menubar,
  `F11` tela cheia, `Ctrl+Shift+K` janela de atalhos, `F1` Ajuda. Todos reconfiguráveis.
- Temas claro/escuro, escala de interface (80–150%), cor de destaque, ícones preenchidos.
- Exportar/importar modelo de configuração (JSON) e backup/restauração completos.
- Integração com o tema do sistema e janela nativa quando compilado com Tauri.

## Estrutura do projeto

```
.
├── Cargo.toml                  # workspace
├── crates/
│   ├── wpcore-core/            # motor puro (sem GUI)
│   │   └── src/{files,settings,wallpaper,storage,trash,media,convert,archive,
│   │            apps,monitors,net,util}.rs
│   └── wpcore-manager/         # binário (Tauri v2 + bridge axum + UI embutida)
│       ├── src/{main,rpc,server,state}.rs
│       ├── ui/{index.html,styles.css,icons.js,app.js,logo.svg}
│       ├── resources/extension/ # extensão GNOME embutida
│       └── icons/icon.png
├── packaging/build-deb.sh      # gera dist/*.deb assinado + SHA256SUMS
├── keys/                       # chave pública de assinatura + fingerprint
├── dist/                       # artefatos gerados
└── ARCHITECTURE.md
```

## Compilar

Dependências de sistema (Debian/Ubuntu 24.04+):

```bash
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev \
  libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libsecret-1-dev
```

```bash
source ~/.local/bin/livecore-build-env   # se existir no seu ambiente
cargo build --release                    # target/release/wallpcore-manager (~11 MB)
```

A UI é estática e embutida com `include_str!`/`include_bytes!`: após alterar arquivos em
`crates/wpcore-manager/ui/`, recompile o binário.

## Executar

```bash
./target/release/wallpcore-manager                 # janela nativa
./target/release/wallpcore-manager --bridge-only --port 47899   # só servidor HTTP+API
```

Modos extras: `--headless` (sem janela, mantém bridge/P2P), `--port N`, `--token T`.
O bridge imprime `WPCORE_BRIDGE http://127.0.0.1:<porta>/?token=<hex>`.

## Instalar via .deb

```bash
packaging/build-deb.sh          # compila release, empacota, assina e gera checksums
sudo apt install ./dist/wallpcore-manager_1.2.0_amd64.deb
# ou: sudo dpkg -i dist/wallpcore-manager_1.2.0_amd64.deb && sudo apt -f install
```

O pacote instala:
- `/opt/wallpcore-manager/wallpcore-manager` (+ link `/usr/bin/wallpcore-manager`)
- `/usr/share/applications/wallpcore-manager.desktop`
- `/usr/share/icons/hicolor/{16..512}x{16..512}/apps/wallpcore-manager.png` e pixmaps
- `/usr/share/metainfo/com.wallpcore.manager.metainfo.xml`
- `/usr/share/doc/wallpcore-manager/{copyright,README.md}`
- `/usr/share/wallpcore-manager/extension/wpcore-video@wpcore/` (cópia de referência)

Dependências: `libgtk-3-0`, `libwebkit2gtk-4.1-0`, `libjavascriptcoregtk-4.1-0`,
`libsoup-3.0-0`, `libsecret-1-0`.
Recomendados: `mpv`, `ffmpeg`, `zip`, `unzip`, `p7zip-full`, `util-linux`, `xdg-utils`,
`gnome-shell-extension-prefs`. Sugerido: `rar` (para criar `.rar`).

## Assinatura e verificação

- Chave: **Flavio Tiago Solai <solai_music@hotmail.com>** — Key ID `44F0A0811A1D35BC`
- Fingerprint: `AFEC5F263D1839FCFEE7DFC344F0A0811A1D35BC` (ed25519)
- Chave pública: `keys/wallpcore-signing-key.asc`

```bash
gpg --import keys/wallpcore-signing-key.asc
gpg --verify dist/wallpcore-manager_1.2.0_amd64.deb.asc dist/wallpcore-manager_1.2.0_amd64.deb
(cd dist && sha256sum -c SHA256SUMS && gpg --verify SHA256SUMS.asc SHA256SUMS)
```

## Limitações conhecidas

- **Vídeo no GNOME**: a extensão usa a camada de fundo do Shell e `org.gnome.Shell.Eval`
  pode estar desabilitado em algumas versões/distros; o app tenta a extensão primeiro e
  reporta o estado na Ajuda/Diagnóstico. Após atualizar a extensão pode ser necessário
  encerrar e reabrir a sessão GNOME.
- O GNOME aplica o **mesmo papel de parede a todos os workspaces**; vídeo é suportado por
  monitor (seleção de monitores no painel Aplicação).
- **Rede local**: senha trafega em texto claro na LAN (sem TLS); use apenas em rede confiável.
  FTP/SMB/WebDAV e Nuvem são entradas de UI que abrem via gvfs/aplicativo padrão ou links
  manuais (sem cliente nativo completo embutido ainda).
- **APK** (cliente/servidor): planejado para versão futura, não incluído.
- **RAR**: criar `.rar` exige o binário `rar` instalado (licença própria); extrair `.rar`
  funciona com `unrar`/`7z`/`bsdtar`.
- **Conversão**: requer `ffmpeg` (e `ffprobe`) no PATH; a velocidade depende do hardware.
- **Share**: e-mail usa `xdg-email`; Bluetooth usa `bluetooth-sendto` (bluez-tools).
- **Slideshow**: só se aplica a wallpapers de imagem; vídeo é contínuo.

## Migração do Wpcore 1.0.0 (Electron)

O app antigo usava a mesma extensão (`wpcore-video@wpcore`, v6) e reinstalava a versão dele
a cada login via autostart. Para evitar conflito:

```bash
# remove o pacote antigo (precisa de sudo; o desinstalador do V1.2 não toca nele sozinho)
sudo apt remove wpcore
# remove restos do menu/launcher, se existirem
sudo rm -f /usr/share/applications/wpcore.desktop
```

Os arquivos de usuário do app antigo (autostart, launcher `~/.local/bin/wpcore`,
`~/.local/bin/wpcore-cli`, cópia antiga da extensão e AppImage) podem ser removidos com
segurança; o V1.2 mantém apenas o bundle de `mpv` em `~/.local/share/wpcore/mpv` e o
estado em `~/.local/share/wpcore/video-support`. A extensão antiga deve ser desinstalada
com `gnome-extensions uninstall wpcore-video@wpcore` (ou apenas deixe o V1.2 sobrescrever
e reativar a extensão no primeiro boot).

## Solução de problemas

- Ver estado do bridge: `curl` no endpoint `/rpc?token=...` com header `X-Wpcore-Token`.
- Logs de desenvolvimento: `WPCORE_BRIDGE_DEBUG=1 ./wallpcore-manager --bridge-only`.
- Configurações em `~/.config/wallpcore-manager/settings.json` (ou diretório XDG do app);
  miniaturas em cache `~/.cache/wallpcore-manager/thumbs`.
