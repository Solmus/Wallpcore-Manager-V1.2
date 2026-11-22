# Wpcore — Wallpaper Studio

O **Wpcore** é um gerenciador e reprodutor de papéis de parede para Linux construído com Electron e interface web customizada, projetado para lidar com imagens estáticas, imagens animadas e vídeos ao vivo na área de trabalho, preservando o layout, os painéis retráteis, o divisor ajustável e os controles da interface.

---

## 1. Visão Geral da Arquitetura

O projeto separa a interface visual, a ponte de comunicação com o sistema operacional e a lógica de integração com ambientes gráficos e extensões:

- **`index.html`**: interface principal do **Wpcore — Wallpaper Studio**, mantendo os painéis retráteis, o menu superior, a barra de abas da biblioteca, o inspetor lateral redimensionável e os controles de ambiente, incluindo a seção **Instalar suporte a vídeo** logo abaixo de **Driver de vídeo**.
- **`main.js`**: processo principal do Electron responsável por criar a janela da aplicação, registrar handlers IPC (`wpcore:get-environment`, `wpcore:pick-folder`, `wpcore:scan-folders`, `wpcore:install-video-support`, `wpcore:apply-wallpaper`, `wpcore:stop-video`, `wpcore:quit`) e coordenar ações com o sistema.
- **`preload.js`**: ponte entre o contexto da página e o processo principal quando necessário.
- **`src/video-support.js`**: módulo responsável por localizar ou criar os diretórios de suporte no espaço do usuário, gravar os arquivos da extensão e do manifesto e verificar o estado do serviço D-Bus.
- **`src/library-scanner.js`**: módulo de varredura recursiva de diretórios para indexar imagens e vídeos suportados.
- **`extension/wpcore-video@wpcore/`**: arquivos base da extensão (`metadata.json` e `extension.js`) utilizados para expor o serviço de fundo e controlar a camada de vídeo.
- **`build-appimage.sh`, `AppRun`, `wpcore.desktop` e `package.json`**: estrutura de inicialização e empacotamento para distribuição em Linux (`AppImage`).

---

## 2. Erros de Compatibilidade Encontrados e Como Foram Corrigidos

### 2.1. Scripts de pós-instalação bloqueados no `npm` (`install-scripts`)
- **Problema**: Ao instalar dependências com o `npm`, o gerenciador bloqueou scripts de ciclo de vida (`postinstall: node install.js`) do `electron`, impedindo que o binário nativo fosse preparado automaticamente na primeira tentativa.
- **Correção**: Aprovar explicitamente os scripts do pacote com `npm install-scripts approve electron` e executar `npm install` novamente, validando o binário em `./node_modules/.bin/electron --version`.

### 2.2. Ausência do `appimagetool` no `PATH` do sistema
- **Problema**: Ao rodar `./build-appimage.sh`, o script detectava que `appimagetool` não estava instalado no sistema e interrompia a geração do `.AppImage`.
- **Correção**: Disponibilizar o binário `appimagetool-x86_64.AppImage` com permissão executável (`chmod +x`) em `/usr/local/bin/appimagetool`, permitindo que `./build-appimage.sh` gere `release/Wpcore-1.0.0.AppImage`.

### 2.3. Confusão entre "instalar" e "executar" um `.AppImage` e restrições de sandbox/runtime
- **Problema**: Arquivos `.AppImage` são executáveis portáteis e não se "instalam" como pacotes tradicionais via shell; além disso, em ambientes Linux/Electron com restrições de namespace ou runtime, a execução direta pode exigir permissão explícita (`chmod +x`), a flag `--no-sandbox` ou execução via `./AppRun` durante testes locais.
- **Correção**: Garantir `chmod +x ./release/Wpcore-1.0.0.AppImage`, testar a execução direta com `./release/Wpcore-1.0.0.AppImage --no-sandbox` e manter `./AppRun` funcional para iniciar o app diretamente a partir da pasta do projeto quando necessário.

### 2.4. Pastas de extensão ausentes e necessidade de reiniciar a sessão gráfica
- **Problema**: A extensão de vídeo no plano de fundo precisa existir no diretório de extensões do usuário para ser reconhecida pelo ambiente gráfico, e alterações/instalações de extensão no GNOME Shell só são carregadas completamente após reiniciar a sessão do usuário (logout/login).
- **Correção**: O módulo `src/video-support.js` verifica e cria automaticamente as pastas necessárias (`~/.local/share/gnome-shell/extensions/wpcore-video@wpcore` e `~/.local/share/wpcore/video-support`), grava `metadata.json`, `extension.js` e `support-manifest.json`, tenta habilitar a extensão e exibe o aviso explícito para **reiniciar a sessão (logout/login)** a fim de ativar o vídeo no plano de fundo.

### 2.5. Vídeo aplicado, mas parado no primeiro quadro
- **Problema**: a versão anterior iniciava um `ffmpeg` a cada 120 ms com `-frames:v 1` e sempre gravava o mesmo arquivo (`/tmp/wpcore-gnome-bg-frame.png`). Como cada processo começa o vídeo do zero, todos extraiam o **quadro 0**; além disso, o Shell lia o PNG enquanto ele era sobrescrito (erros `i/o error` no journal) e a URI nunca mudava, mantendo a textura em cache. Em vídeos 4K havia ainda dezenas de processos sobrepostos por segundo.
- **Correção**: a extensão passou a manter **um único `ffmpeg` contínuo** (`-re -stream_loop -1`, `fps=12`, redimensionado para o monitor), gravando JPGs numerados em `/tmp/wpcore-video-frames/frame-%06d.jpg`. Um timer do Shell escolhe sempre o penúltimo quadro (o último pode estar sendo gravado) e troca o `background-image` com um nome de arquivo novo, o que elimina o cache e as leituras parciais. `StopVideo` encerra o processo, remove o timer, a camada e os quadros antigos. A versão do `metadata.json` subiu para `3`.
- **Atenção**: alterar `extension.js` exige recarregar o código no GNOME Shell. No Wayland isso significa **logout/login**; `disable`/`enable` via `gnome-extensions` não recarrega o módulo no GNOME 51, e o método D-Bus `ReloadExtension` não está implementado. Após o login, aplique o vídeo novamente pelo Wpcore.

### 2.6. Intermitência, modos de ajuste e troca de vídeo (versão 4)

- **Diagnóstico** (comparamos com o Hidamari 3.7 em `~/hidamari-master` e com a extensão `live-lockscreen` já instalada):
  1. **Intermitência (volta à foto a cada ~2 s)**: a versão 3 gerava 12 JPGs/s com `ffmpeg`, trocava o `background-image` do `St.Widget` e apagava o quadro anterior logo em seguida. O carregamento de textura do Shell é assíncrono; quando o arquivo já não existia, a textura falhava e o ator ficava transparente, revelando o wallpaper do `gsettings` por baixo. Além disso, a camada era adicionada ao `_backgroundGroup` sem garantia de ficar acima dos atores que o `BackgroundManager` recria.
  2. **Modos de ajuste ignorados**: a interface enviava `scaleMode`, mas `main.js` descartava o valor e a extensão fixava `background-size: cover`. Por isso apenas "Preencher" parecia funcionar. O `picture-options` do GNOME também não era alterado para imagens.
  3. **Troca de vídeo sem efeito**: `apply-wallpaper` chamava `installVideoSupport()` a cada aplicação. Isso reescrevia `extension.js` em disco e rodava `gnome-extensions enable`, derrubando/reiniciando o serviço D-Bus no meio da troca. A extensão também destruía a camada e todos os quadros antes de iniciar o novo vídeo.
  4. **Custo**: gerar JPGs 4K a 12 fps no processo do Shell era caro; o Hidamari nunca traz frames para o processo da interface — ele deixa o player (libvlc) desenhar diretamente em uma janela de desktop por monitor.

- **Correção aplicada (conceito Hidamari/live-lockscreen adaptado ao GNOME Shell)**:
  - Um único player **`mpv` contínuo** com `--loop-file=inf` e IPC (`loadfile … replace`) troca o vídeo **sem reiniciar o player** e sem tocar no `gsettings`.
  - A janela do player é movida para o `global.stage` abaixo de tudo; um **`Clutter.Clone` por monitor** é colocado no `_backgroundGroup` sempre acima do wallpaper estático (`set_child_above_sibling`).
  - Um **ator preto opaco (blackout)** cobre cada monitor durante o carregamento e só é removido após o evento `playback-restart`, eliminando o "pisca" — equivalente ao fallback estático do Hidamari, porém sem mexer no wallpaper do sistema.
  - A escala é calculada uma única vez em `getScale()` (`stretch`, `fit`, `fill`, `center`, `tile`) e aplicada ao wrapper de cada monitor; o mesmo valor é enviado por `SetVideoWithScale(path, mode)` e, para imagens, vira `picture-options` no GSettings. Em vídeo, `tile` usa o tamanho natural centralizado (ladrilho é aplicável apenas a imagens estáticas).
  - `installVideoSupport()` agora só copia arquivos **quando o conteúdo muda** e só chama `gnome-extensions enable` se a extensão não estiver habilitada  — fim da reescrita em runtime.
  - `StopVideo()` encerra o mpv, restaura a janela, remove os clones e o blackout; `GetStatus()` expõe estado para diagnóstico.

- **Requisito**: `mpv` (presente em `/usr/bin/mpv`). O `ffmpeg` não é mais usado pelo wallpaper ao vivo.
- **Atenção**: a versão 4 do `extension.js` precisa de **logout/login** para ser carregada no GNOME 51.

### 2.7. Troca de wallpaper, escala e identidade visual (v5)

- **Troca de vídeo por imagem**: `wpcore:apply-wallpaper` agora chama `StopVideo()` via D-Bus **antes** de gravar `picture-uri`/`picture-options`. A camada do mpv deixa de cobrir o wallpaper estático, então não é mais preciso encerrar o vídeo manualmente. Para vídeo, a própria extensão substitui a fonte com `loadfile … replace` (`SetVideoWithScale`), mantendo um único player.
- **Modos de escala**: `center` era mapeado para `center`, valor inválido no GSettings (`centered` é o correto); o envio agora usa `fill → zoom`, `fit → scaled`, `stretch → stretched`, `center → centered`, `tile → wallpaper`. Alterar o seletor **Escala** aplica a mudança na hora: `picture-options` para imagens e `SetScaleMode` para o vídeo em execução, sem precisar reaplicar o arquivo.
- **Logo/dock**: a marca da interface (`brand-mark` e `docked-brand-mark`) passou a usar `./build/icon.png` no lugar da letra "W". O `build-appimage.sh` replica `build/icon.png` na raiz do AppDir (alvo do `.DirIcon`) e em `usr/share/icons/hicolor/256x256/apps/wpcore.png`; o `wpcore.desktop` usa `Icon=wpcore` e `StartupWMClass=Wpcore`, e o Electron chama `app.setName('Wpcore')` para manter o `WM_CLASS` estável. No desktop, o ícone também foi registrado em `~/.local/share/icons/hicolor/{256x256,512x512}/apps/wpcore.png` e o cache de temas foi atualizado.
- **Atenção**: se o GNOME ainda estiver com a extensão v3 em memória (ver `./bin/wpcore-cli.js status` falhando em `GetStatus`), faça logout/login depois de atualizar. A v4 já está gravada no disco e no AppImage; o Shell carrega essa versão no próximo login.

### 2.8. Player de vídeo invisível na dock (v5.1)

- Ao anexar a janela do mpv ao `global.stage`, a extensão chama `metaWindow.hide_from_window_list()` (API pública do Mutter 51) para removê-la da dock, do Activities e do alt-tab. Como fallback para versões antigas, usa `set_skip_taskbar(true)`/`set_skip_pager(true)` quando disponíveis.
- `StopVideo()` chama `show_in_window_list()` antes de devolver a janela ao `window_group`, restaurando o estado normal.
- `metadata.json` subiu para a versão 5. Como o GNOME 51 no Wayland não recarrega módulos de extensão em runtime, é necessário **logout/login** depois de instalar para o código entrar em vigor.

### 2.9. Velocidade e slideshow funcionais (v6)

- **Botão "Pausar / Retomar" removido**: ele só trocava um rótulo na interface e não interferia no mpv. O grupo "Pausa inteligente" permanece como preferência visual, sem promessa de controle do player.
- **Velocidade**: o slider agora envia `SetSpeed` via D-Bus; a extensão normaliza o valor (0,5–2,0), salva em `state.json` e aplica `set_property speed` no mpv em execução. Ao iniciar/trocar um vídeo, o valor salvo é reaplicado (`--speed=` no `mpv` e comando IPC após `loadfile`). Sem vídeo ativo, a escolha fica guardada para o próximo arquivo. Enquanto o Shell ainda estiver na v5 em memória, `main.js` faz fallback para o IPC do mpv e grava o mesmo `state.json`, então a velocidade funciona **sem exigir logout**; a v6 passa a cuidar disso nativamente no próximo login.
- **Slideshow**: o botão passa a iniciar e parar de verdade (`▶ Iniciar slideshow` / `■ Parar slideshow`). A rotação aplica o primeiro item imediatamente e troca a cada `intervalo` segundos; alterar intervalo, conteúdo (imagens/víodos/todos) ou ordem aleatória reajusta a fila em tempo real. O checkbox "Ativar rotação automática" também liga/desliga, e aplicar um wallpaper manualmente encerra a rotação para devolver o controle ao usuário.
- `GetStatus()` agora inclui `speed`, e o CLI aceita `wpcore-cli speed 1.2`.
- `metadata.json` subiu para a versão **6**. Como o GNOME 51 no Wayland não recarrega módulos de extensão em runtime, é necessário **logout/login** para o método `SetSpeed` existir.

---

## 3. Como Funciona a Implementação das Extensões

A implementação de suporte a vídeo no plano de fundo segue um fluxo em três etapas:

1. **Preparação de diretórios e arquivos (`src/video-support.js`)**
   - Resolve os caminhos no diretório home do usuário (`~/.local/share/gnome-shell/extensions/wpcore-video@wpcore` e `~/.local/share/wpcore/video-support`) e o diretório embutido da extensão no pacote.
   - Garante a existência das pastas com `fs.mkdirSync(..., { recursive: true })`.
   - Copia ou gera `metadata.json` e `extension.js` com permissões `0o644` e salva um `support-manifest.json` registrando a instalação e as pastas criadas.

2. **Habilitação e comunicação via D-Bus (`extension/wpcore-video@wpcore/extension.js` e `main.js`)**
   - A extensão exporta o objeto na sessão D-Bus sob o barramento/interface `org.gnome.Wpcore.Wallpaper` no caminho `/org/gnome/Wpcore/Wallpaper`, expondo `SetVideo(path)`, `SetVideoWithScale(path, mode)`, `SetScaleMode(mode)`, `SetSpeed(speed)`, `StopVideo()` e `GetStatus()`.
   - Quando ativada, mantém um player `mpv` único, move a janela dele para o `global.stage` abaixo de tudo e cria um clone por monitor no `_backgroundGroup`, com blackout opaco enquanto o primeiro quadro não está pronto. A escala é aplicada no wrapper do monitor, nunca no clone.
   - O processo principal (`main.js`) invoca esses métodos via `gdbus` ao aplicar ou encerrar um vídeo, e consulta se o serviço D-Bus está ativo para atualizar o status do ambiente na interface.

3. **Ciclo de sessão do usuário**
   - Após instalar ou atualizar os arquivos da extensão, o usuário deve **encerrar e iniciar novamente a sessão (logout/login)** para que o compositor/shell carregue a extensão e registre o serviço `org.gnome.Wpcore.Wallpaper` na sessão ativa.

---

## 4. Verificação das instruções no GNOME (validado em GNOME 51 / Wayland)

As instruções acima foram conferidas no ambiente real. O fluxo está correto, mas depende de quatro pontos que devem ser conferidos antes de acusar falha no vídeo:

1. **`mpv` é obrigatório**: a extensão usa `mpv` como player contínuo e renderiza a janela dele na camada de fundo. Verifique com `command -v mpv` (no ambiente testado: `/usr/bin/mpv`). O `ffmpeg` não participa mais do wallpaper ao vivo.
2. **Arquivos da extensão íntegros**: `~/.local/share/gnome-shell/extensions/wpcore-video@wpcore/extension.js` precisa ser JavaScript válido com `export default class ...`. Se contiver linhas `printf`, `cat >` ou outro texto de shell, a extensão entra em `Estado: ERROR` e o D-Bus nunca sobe. Abrir o Wpcore (ou rodar `installVideoSupport`) recopia os arquivos corretos do pacote.
3. **Extensões de usuário habilitadas**: `gsettings get org.gnome.shell disable-user-extensions` deve retornar `false`; confirme com `gnome-extensions enable wpcore-video@wpcore`.
4. **Reiniciar a sessão é obrigatório no Wayland**: `Alt+F2` + `r` só funciona em X11. No Wayland, faça **logout/login**. Antes disso, `gnome-extensions info wpcore-video@wpcore` pode continuar mostrando a versão/estado antigos e o `gdbus` abaixo pode falhar — isso é esperado.

Após o logout/login, valide com:

```bash
gnome-extensions info wpcore-video@wpcore    # Estado deve ser ATIVADO/ACTIVE
gdbus call --session \
  --dest org.gnome.Wpcore.Wallpaper \
  --object-path /org/gnome/Wpcore/Wallpaper \
  --method org.freedesktop.DBus.Peer.Ping    # deve responder sem erro
./bin/wpcore-cli.js set-video /caminho/do/video.mp4
./bin/wpcore-cli.js stop
```

Se o `gdbus` responder `ServiceUnknown`, a extensão ainda não foi carregada: repita o logout/login e confira o estado novamente.
