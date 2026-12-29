<p align="center">
  <img src="crates/wpcore-manager/ui/logo.svg" alt="Wallpcore Manager" width="128">
</p>

<h1 align="center">Wallpcore Manager V1.4</h1>

Gerenciador de arquivos + wallpapers para Linux (GNOME), com motor próprio em **Rust**
(`wpcore-core`) e interface **Tauri v2 / WebKitGTK** embutida no binário.

> Sucessor do Wpcore Electron. A interface segue o visual do `Modelo Inspiração.html`
> (tema escuro, destaque vermelho, ícones SVG minimalistas).

## Novidades da V1.4

- **Barra de endereço editável** com breadcrumb clicável: clique em qualquer segmento do
  caminho para abrir a pasta ou clique na área após o último segmento para digitar um
  caminho (`~`, caminhos relativos, `.`, `..`); **Enter** abre e **Esc** cancela.
- **Menu de contexto de imagens/vídeos** reorganizado: **Abrir** (abre no aplicativo padrão,
  em janela externa) → **Abrir com...** → **Aplicar wallpaper** → demais opções.
- **Duplo clique em imagem/vídeo** agora abre no aplicativo padrão (antes aplicava como
  wallpaper). O wallpaper continua disponível pelo menu de contexto e pelo atalho **Enter**.
- **Dica ao passar o mouse** sobre imagens/vídeos na grade: *“Pressione enter para aplicar
  como plano de fundo”*.
- Removida a opção **Pré-visualizar em tela cheia** do menu de contexto (usar **Abrir com...**
  ou a prévia interna do painel direito).
- **Atualizações integradas pelo GitHub** (`Solmus/Wallpcore-Manager`):
  - Botão de atualizar na barra superior com as opções **Verificar atualizações agora**,
    **Baixar e atualizar depois**, **Intervalo de atualizações** (1 dia, 7 dias ou 30 dias),
    **Pausar Atualizações** e **Não atualizar**. O intervalo escolhido controla sozinho a
    verificação automática (1 dia = a cada 24 h; não há opção redundante de “atualizar
    automaticamente”).
  - Quando não há versão nova, o app informa **“Seu Wallpcore Manager já está na última
    versão”**.
  - **Baixar e atualizar depois** abre o popup **Download** com barra de progresso de
    **0% a 100%**, verifica o SHA-256 quando disponível e permite instalar o `.deb` na hora
    (via PolicyKit) ou deixar para depois.
  - A verificação automática respeita **Pausar Atualizações** e **Não atualizar**; a
    verificação manual continua disponível.
- Empacotamento e metadados atualizados para **Wallpcore Manager V1.4** (`1.4.0`).

## Recursos

### Gerenciador de arquivos
- Navegação por pastas com breadcrumb clicável (clique em qualquer segmento do caminho
  para abrir aquela pasta) e barra de endereço editável: clique na área após o último
  segmento para digitar; Backspace apaga, Ctrl+C/Ctrl+V copia/cola, Enter abre o
  diretório digitado e Esc cancela. Também inclui pilha voltar/avançar, busca recursiva
  e filtro local.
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
  - **Celulares/tablets/câmeras via USB (MTP/PTP/AFC)** detectados automaticamente por
    udev/GIO e exibidos na hora, mesmo antes de montar (ex.: Xiaomi/POCO, Samsung, iPhone).
    A lista é atualizada automaticamente a cada 10 s (e ao focar a janela); ao conectar ou
    remover um aparelho aparece um aviso. Clique no aparelho para montar via `gio`/`gvfs` e
    abrir; no celular escolha **Transferir arquivos (MTP)** e desbloqueie a tela.
  - **Lixeira** com menu de contexto completo (restaurar, esvaziar, excluir permanente…);
  - **Rede local** (dispositivo, FTP, SMB, WebDAV, criar conexão). Botão direito em
    FTP/SMB/WebDAV (ou em Criar) → **Como criar → Passo a passo**, com tutorial ilustrado
    (servidor, IP, usuário/senha, firewall, teste e preenchimento no Wallpcore), além do
    botão de ajuda dentro do diálogo de conexão;
  - **Nuvem**: contas reais de **Google Drive, OneDrive, Dropbox, Nextcloud/ownCloud e WebDAV**
    pelo **rclone embutido** no `.deb`. Google Drive/OneDrive/Dropbox usam OAuth pelo navegador
    (o app abre a página, detecta a autorização e já monta a conta); Nextcloud e WebDAV usam
    endereço + usuário/senha. As contas montadas aparecem como pastas navegáveis no próprio app
    (listar, abrir, enviar, renomear, copiar, mover, lixeira…) e podem ser desmontadas ou
    removidas pelo menu de contexto. Contas do **GNOME Contas online** (gvfs) que expõem
    arquivos também aparecem na seção; no GNOME 50 as contas Google do gvfs não expõem mais
    arquivos e o app orienta a conectar pelo rclone;
  - Locais, pastas adicionadas e marcadores.
  - Ícones e rótulos personalizáveis (botão direito em qualquer seção/item).
- **Painel direito** (retrátil, `Alt+Y`), seções recolhíveis com chevron:
  - **Prévia**: play/pause/stop, mudo, volume, velocidade, resolução, bitrate, CBR/VBR,
    tela cheia interna (mantém controles, captura de tela, fecha com botão/ESC/`Alt+F4`);
    arquivos de áudio tocam na mesma área de prévia com **visualizador de ondas em tempo real**
    (WebAudio/Canvas, com animação alternativa quando o WebAudio não está disponível) e duplo
    clique abre o seletor de **player de mídia**;
  - **Arquivo**: nome, caminho e ações rápidas;
  - **Detalhes**: tamanho, tipo, datas, resolução, bitrate, duração, MIME;
  - **Aplicação**: monitores (todos ou um específico) e workspaces;
  - **Exibição**: automática, aleatória, alfabética e intervalo (slideshow);
  - **Converter**: ações rápidas; botão direito abre a janela completa com abas
    **Áudio** (mp3/aac/flac + qualidade) e **Vídeo** (mp4/mkv/webm/avi + qualidade, VBR/CBR,
    resolução, bitrate); acompanhe em **Tarefas**.
- **Menu de contexto**: **Abrir** (abre no aplicativo padrão, em janela externa), **Abrir com...**
  (escolhe qualquer aplicativo instalado via atalhos `.desktop`, com opção de lembrar/definir
  como padrão), **Aplicar wallpaper** (imagens/vídeos; também pelo atalho Enter), extrair
  áudio, converter vídeo, copiar/recortar/colar, duplicar, renomear,
  compartilhar (e-mail, Bluetooth,
  caminhos, link `file://`), compactar (zip/7z/tar/rar), extrair aqui/para…, mover para a
  lixeira, excluir permanentemente, propriedades, copiar caminho, abrir pasta.
  Ao passar o mouse sobre imagem/vídeo aparece a dica *“Pressione enter para aplicar como
  plano de fundo”*; o duplo clique abre o arquivo no aplicativo padrão.
- **Lixeira**: restaurar, excluir permanentemente, esvaziar, propriedades.
- **Monitoramento de tarefas** (conversões, compactações, cópias, downloads/rede).

### Wallpapers
- Imagem (gsettings GNOME) e **vídeo ao vivo** via extensão GNOME Shell `wpcore-video@wpcore`
  (**Wallpcore Video Background**, D-Bus `org.gnome.Wpcore.Wallpaper`) + `mpv` embutido como processo filho.
- A extensão é embutida no binário e instalada/atualizada em runtime em
  `~/.local/share/gnome-shell/extensions/wpcore-video@wpcore`.
- **Estabilidade e blur da janela (extensão v9)**: mantém a correção de encerramento/troca
  de vídeo (o ator da janela descartado pelo Mutter não é mais reposicionado — causa de
  SIGSEGV no `gnome-shell`) e adiciona o **blur de fundo atrás da janela do gerenciador**:
  um clone do fundo do desktop com `Shell.BlurEffect` é inserido atrás da janela translúcida
  (`Wallpcore Manager`), configurável em tempo real por D-Bus (`SetManagerBlur`) e pelo
  arquivo `~/.local/share/wpcore/video-support/manager.json`. Antes de aplicar, o app valida
  o arquivo com `ffprobe` (precisa ter faixa de vídeo válida) e bloqueia o vídeo enquanto a
  extensão em execução for anterior à v9, pedindo logout/login para carregar a versão nova.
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
- **Janela translúcida com blur** (Configurações → *Aparência da janela…*): liga/desliga a
  transparência, ajusta a opacidade do fundo (35–100%), o raio do blur (8–96 px) e o uso de
  ícones do sistema. A janela Tauri é criada com fundo transparente; os painéis usam vidro
  fosco em CSS e a extensão GNOME v9 aplica o blur real atrás da janela (pode ser combinado
  com o *Blur my Shell*).
- **Ícones e pastas do GNOME**: a UI usa os ícones do tema atual (WhiteSur, Adwaita, Yaru…)
  via rota `/theme-icon` com cache e fallback automático para os SVGs embutidos (desativável
  em *Aparência da janela*). As pastas padrão respeitam `~/.config/user-dirs.dirs`
  (Imagens, Vídeos, Documentos, Downloads, Músicas, Área de trabalho).
- **Leveza**: ícones e pastas reaproveitam o tema do GNOME (menos SVGs renderizados), a
  grade usa `content-visibility`, o polling foi reduzido (rede 8 s, armazenamentos 10 s,
  pausa 20 s) e o perfil release usa LTO/strip.
- Exportar/importar modelo de configuração (JSON) e backup/restauração completos.
- Integração com o tema do sistema (ícones, pastas e cor de destaque do GNOME) e janela
  nativa translúcida quando compilado com Tauri.
- **Atualizações**: botão de atualizar na barra superior (e itens em Ajuda/Configurações).
  Consulta a release mais recente em
  [github.com/Solmus/Wallpcore-Manager](https://github.com/Solmus/Wallpcore-Manager/releases),
  baixa o `.deb` (ou AppImage) em `~/.cache/wpcore-manager/updates/` com progresso
  0–100% e instala com `pkexec apt-get install -y` (ou `dpkg -i`). O download usa `curl`
  (ou `wget`) e valida tamanho/SHA-256 quando a API do GitHub informa o digest. As
  configurações ficam em `settings.json`: `updateIntervalDays` (1, 7 ou 30),
  `updatePaused`, `updateDisabled` e `updateLastCheck`. O padrão é verificar a cada 24 h
  (1 dia); ao escolher um intervalo as verificações automáticas voltam a ficar ativas.
  **Pausar Atualizações** suspende temporariamente as verificações automáticas e
  **Não atualizar** desativa as automáticas; **Verificar atualizações agora** funciona
  sempre manualmente.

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
│       ├── ui/{index.html,styles.css,icons.js,app.js,logo.svg,logo.png}
│       ├── resources/extension/ # extensão GNOME embutida
│       └── icons/icon.png
├── packaging/build-deb.sh      # gera dist/*.deb assinado + SHA256SUMS (bibliotecas do sistema)
├── packaging/build-appimage.sh # gera dist/*.AppImage portável/autocontido assinado
├── keys/                       # chave pública de assinatura + fingerprint
├── dist/                       # artefatos gerados
└── ARCHITECTURE.md
```

O verificador de atualizações fica em `crates/wpcore-core/src/update.rs` (API de releases
do GitHub, comparação de versões, download com progresso/SHA-256) e é exposto pelas RPCs
`update.check`, `update.status`, `update.download` e `update.install` em
`crates/wpcore-manager/src/rpc.rs`.

## Compilar

Dependências de sistema (Debian/Ubuntu 24.04+):

```bash
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev \
  libsoup-3.0-dev libjavascriptcoregtk-4.1-dev libsecret-1-dev
```

```bash
source ~/.local/bin/livecore-build-env   # se existir no seu ambiente
cargo build --release                    # target/release/wallpcore-manager (~12 MB)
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
# O rclone embutido é procurado em packaging/rclone, /opt/wallpcore-manager/rclone,
# no PATH ou via RCLONE_BIN; o copyright do rclone vem de
# /usr/share/doc/rclone/copyright (ou RCLONE_COPYRIGHT):
RCLONE_BIN=/caminho/para/rclone RCLONE_COPYRIGHT=/caminho/copyright packaging/build-deb.sh
sudo apt install ./dist/wallpcore-manager_1.4.0_amd64.deb
# ou: sudo dpkg -i dist/wallpcore-manager_1.4.0_amd64.deb && sudo apt -f install
```

O pacote instala:
- `/opt/wallpcore-manager/wallpcore-manager` (+ link `/usr/bin/wallpcore-manager`)
- `/opt/wallpcore-manager/rclone` (rclone embutido para as contas em nuvem)
- `/usr/share/applications/wallpcore-manager.desktop`
- `/usr/share/icons/hicolor/{16..512}x{16..512}/apps/wallpcore-manager.png` e pixmaps
- `/usr/share/metainfo/com.wallpcore.manager.metainfo.xml`
- `/usr/share/doc/wallpcore-manager/{copyright,copyright-rclone,README.md}`
- `/usr/share/wallpcore-manager/extension/wpcore-video@wpcore/` (cópia de referência)

Dependências (geradas a partir do `DT_NEEDED` real do binário, com alternativas
`nome-antigo | nome-t64` para funcionar em Debian/Ubuntu antigos e nos ciclos t64):
`libgtk-3-0 | libgtk-3-0t64`, `libgdk-pixbuf-2.0-0 | libgdk-pixbuf-2.0-0t64`,
`libglib2.0-0 | libglib2.0-0t64`, `libcairo2`, `libdbus-1-3`, `libwebkit2gtk-4.1-0`,
`libsoup-3.0-0`, `libjavascriptcoregtk-4.1-0`, `libsecret-1-0`,
`libgcc-s1 | libgcc1`, `libc6`; ferramentas de runtime: `fuse3`, `libglib2.0-bin`
(`gio`/`gsettings`), `util-linux` (`lsblk`), `xdg-utils` (`xdg-open`) e `curl`
(verificação/download de atualizações; o app também aceita `wget`). Recomendados:
`mpv | mplayer`, `ffmpeg`, `zip`, `unzip`, `p7zip-full`, `util-linux`,
`gnome-shell-extension-prefs`, `xdg-utils`. Sugerido: `rar` (para criar `.rar`).

**Política do pacote `.deb`:** ele **não empacota bibliotecas compartilhadas** (usa
sempre as do sistema declaradas em `Depends`) e os scripts `postinst`/`postrm` apenas
atualizam caches de menu/ícones (`update-desktop-database`/`gtk-update-icon-cache`);
nunca removem ou alteram bibliotecas do sistema, nunca mexem em `/etc/passwd` ou
`/etc/shells` e nunca alteram o shell do usuário. O `build-deb.sh` falha se detectar
arquivos `.so` no pacote.

## AppImage portável (autocontido)

```bash
packaging/build-appimage.sh     # compila, empacota, assina e atualiza SHA256SUMS
chmod +x dist/wallpcore-manager_1.4.0_x86_64.AppImage
./dist/wallpcore-manager_1.4.0_x86_64.AppImage
```

O AppImage não precisa de instalação (`apt`/`dpkg`) e **não modifica nada do sistema**
(bibliotecas, arquivos ou shell do usuário). Ele é autocontido: leva o binário, o
`rclone`, o WebKitGTK (biblioteca + `WebKitWebProcess`/`WebKitNetworkProcess`/
`WebKitGPUProcess` + `injected-bundle`), os loaders do glycin (decodificação de imagens
do WebKitGTK), GTK 3, GLib/GIO, gdk-pixbuf (loaders), GStreamer (plugins + scanner),
schemas GSettings e módulos GTK, além de todas as bibliotecas de usuário dessas pilhas
(incluindo `bwrap`/`xdg-dbus-proxy` para o sandbox do WebKit). Ficam de fora, vindo do
sistema, apenas as bibliotecas-base: `glibc`/loader/NSS, `libstdc++`/`libgcc_s` e a
pilha de vídeo/drivers (`libGL`, `libEGL`, `libGLX`, `libdrm`, `libgbm`, `libvulkan`,
`libnvidia*` etc.). Caches de runtime são gravados somente em
`~/.cache/wallpcore-manager/appimage/`.
O `appimagetool` e o `patchelf` (usado no RPATH dos loaders do glycin) são usados de
cache local ou baixados automaticamente para `~/.cache/wallpcore-build/` (ou use
`APPIMAGETOOL=/caminho/AppRun`, `PATCHELF_BIN=/caminho/patchelf`). Observação: como o
binário é compilado no Ubuntu 26.04, a `glibc` e o `libstdc++` do sistema-alvo precisam
ser compatíveis com a ABI do build; o restante das dependências não depende das versões
do Ubuntu.

## Assinatura e verificação

- Chave: **Flavio Tiago Solai <solai_music@hotmail.com>** — Key ID `44F0A0811A1D35BC`
- Fingerprint: `AFEC5F263D1839FCFEE7DFC344F0A0811A1D35BC` (ed25519)
- Chave pública: `keys/wallpcore-signing-key.asc`

```bash
gpg --import keys/wallpcore-signing-key.asc
gpg --verify dist/wallpcore-manager_1.4.0_amd64.deb.asc dist/wallpcore-manager_1.4.0_amd64.deb
gpg --verify dist/wallpcore-manager_1.4.0_x86_64.AppImage.asc dist/wallpcore-manager_1.4.0_x86_64.AppImage
(cd dist && sha256sum -c SHA256SUMS && gpg --verify SHA256SUMS.asc SHA256SUMS)
```

## Limitações conhecidas

- **Vídeo no GNOME**: a extensão usa a camada de fundo do Shell e `org.gnome.Shell.Eval`
  pode estar desabilitado em algumas versões/distros; o app tenta a extensão primeiro e
  reporta o estado na Ajuda/Diagnóstico. Após atualizar a extensão (v9) é necessário encerrar
  e reabrir a sessão GNOME (logout/login) para que o Shell carregue o código novo; até lá o
  app recusa aplicar vídeo com uma mensagem explicativa, em vez de arriscar a sessão.
- **Dispositivos MTP/PTP/AFC (celulares, câmeras, iPhone)**: dependem do `gvfs`/`gio` e dos
  monitores `gvfs-mtp-volume-monitor`, `gvfs-gphoto2-volume-monitor` e
  `gvfs-afc-volume-monitor` (pacote `gvfs-backends`). O aparelho precisa estar desbloqueado e
  no modo **Transferir arquivos (MTP)**; em modo apenas carga o Wallpcore mostra o dispositivo
  com a instrução para ativar o MTP. A montagem usa `gio mount` e a pasta aparece em
  `/run/user/<uid>/gvfs/`.
- **Conteúdo do tutorial dinâmico**: o tutorial de FTP/SMB/Peer mostra o IP local e o nome
  mDNS (`<hostname>.local`) detectados no momento (`network.status.primaryIp`/`hostname`/`mdns`),
  com botões para copiar, em vez de usar apenas exemplos fixos.
- **FTPS com IP dinâmico**: o Wallpcore inclui `setup-ftps-dynamic.sh` (também em
  `/usr/share/wallpcore-manager/` no `.deb`). `sudo setup-ftps-dynamic.sh --install` instala o
  `vsftpd` se faltar, ativa FTP+FTPS com certificado autoassinado contendo o IP atual +
  `<hostname>.local`, libera portas no UFW se estiver ativo e instala um gatilho do
  NetworkManager/systemd que regenera o certificado e reinicia o `vsftpd` quando o IP muda.
  Use `--only-ftps` para bloquear o FTP simples ou `--status` para ver IP, certificado e
  serviço. Para conexão estável, use `<hostname>.local` se o cliente resolver mDNS; caso
  contrário, o tutorial do app exibe o IP atual para copiar.
- O GNOME aplica o **mesmo papel de parede a todos os workspaces**; vídeo é suportado por
  monitor (seleção de monitores no painel Aplicação).
- **Nuvem**: usa o rclone embutido em `/opt/wallpcore-manager/rclone` (ou no `PATH`). OAuth
  exige navegador e internet; contas Google do GNOME 50 (gvfs) não expõem arquivos e devem ser
  conectadas pelo rclone. As contas montadas usam FUSE em
  `/run/user/<uid>/wpcore-manager/cloud/` enquanto o app está aberto e são desmontadas ao
  fechar o app; a configuração do rclone fica em `~/.config/rclone/rclone.conf` e os rótulos
  em `~/.config/wpcore-manager/cloud.json`.
- **Rede local**: senha trafega em texto claro na LAN (sem TLS); use apenas em rede confiável.
  FTP/SMB/WebDAV de rede continuam abrindo via gvfs/aplicativo padrão; contas Nextcloud/WebDAV
  com navegação integrada usam a seção Nuvem (rclone).
- **APK** (cliente/servidor): planejado para versão futura, não incluído.
- **RAR**: criar `.rar` exige o binário `rar` instalado (licença própria); extrair `.rar`
  funciona com `unrar`/`7z`/`bsdtar`.
- **Conversão**: requer `ffmpeg` (e `ffprobe`) no PATH; a velocidade depende do hardware.
- **Share**: e-mail usa `xdg-email`; Bluetooth usa `bluetooth-sendto` (bluez-tools).
- **Slideshow**: só se aplica a wallpapers de imagem; vídeo é contínuo.

## Migração do Wpcore 1.0.0 (Electron)

O app antigo usava a mesma extensão (`wpcore-video@wpcore`, v6) e reinstalava a versão dele
a cada login via autostart. O V1.4 usa a extensão v9 embutida; para evitar conflito:

```bash
# remove o pacote antigo (precisa de sudo; o desinstalador do V1.4 não toca nele sozinho)
sudo apt remove wpcore
# remove restos do menu/launcher, se existirem
sudo rm -f /usr/share/applications/wpcore.desktop
```

Os arquivos de usuário do app antigo (autostart, launcher `~/.local/bin/wpcore`,
`~/.local/bin/wpcore-cli`, cópia antiga da extensão e AppImage) podem ser removidos com
segurança; o V1.4 mantém apenas o bundle de `mpv` em `~/.local/share/wpcore/mpv` e o
estado em `~/.local/share/wpcore/video-support`. A extensão antiga deve ser desinstalada
com `gnome-extensions uninstall wpcore-video@wpcore` (ou apenas deixe o V1.4 sobrescrever
e reativar a extensão no primeiro boot).

## Solução de problemas

- Ver estado do bridge: `curl` no endpoint `/rpc?token=...` com header `X-Wpcore-Token`.
- Logs de desenvolvimento: `WPCORE_BRIDGE_DEBUG=1 ./wallpcore-manager --bridge-only`.
- Configurações em `~/.config/wpcore-manager/settings.json` (ou diretório XDG do app);
  miniaturas em cache `~/.cache/wpcore-manager/thumbs`.
- Aparência da janela/blur: `~/.local/share/wpcore/video-support/manager.json` (escrito pelo
  app e monitorado pela extensão `wpcore-video@wpcore`); o tema de ícones e as pastas XDG
  vêm do GNOME (`gsettings`, `~/.config/user-dirs.dirs`).
