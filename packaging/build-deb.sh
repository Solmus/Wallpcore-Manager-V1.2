#!/usr/bin/env bash
# Gera o pacote .deb do Wallpcore Manager V1.4, assina com GPG e cria SHA256SUMS.
#
# Uso: packaging/build-deb.sh [--skip-build]
# Requer: cargo (com ~/.local/bin/livecore-build-env), dpkg-deb, readelf, gpg.
#
# Política do pacote:
#  - usa as bibliotecas compartilhadas do sistema, declaradas em Depends
#    (o .deb NÃO empacota nenhum arquivo .so);
#  - os scripts de manutenção apenas atualizam caches de menu/ícones e nunca
#    removem/alteram bibliotecas do sistema nem o shell do usuário.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
APP="wallpcore-manager"
VERSION="1.4.0"
ARCH="amd64"
PKG_NAME="wallpcore-manager"
MAINTAINER="Flavio Tiago Solai <solai_music@hotmail.com>"
KEY_ID="44F0A0811A1D35BC"
KEY_FPR="AFEC5F263D1839FCFEE7DFC344F0A0811A1D35BC"
DIST="${ROOT}/dist"
KEYS="${ROOT}/keys"
BIN="${ROOT}/target/release/${APP}"
ICON="${ROOT}/crates/wpcore-manager/icons/icon.png"
OUT="${DIST}/${PKG_NAME}_${VERSION}_${ARCH}.deb"
APPIMAGE_BASE="${APP}_${VERSION}_x86_64.AppImage"
RCLONE_BIN="${RCLONE_BIN:-}"
RCLONE_COPYRIGHT="${RCLONE_COPYRIGHT:-}"
if [ -z "${RCLONE_COPYRIGHT}" ]; then
  for cand in /usr/share/doc/rclone/copyright /usr/share/doc/wallpcore-manager/copyright-rclone; do
    [ -f "${cand}" ] && { RCLONE_COPYRIGHT="${cand}"; break; }
  done
fi

info() { printf '[build-deb] %s\n' "$*"; }
fail() { printf '[build-deb] ERRO: %s\n' "$*" >&2; exit 1; }

# Dependências diretas (DT_NEEDED) do binário, mapeadas para nomes de pacote
# disponíveis em Debian/Ubuntu antigos e nos ciclos t64 (24.04+).
needed_depends() {
  local bin="$1" soname pkg dep joined="" i
  local -a deps=()
  while IFS= read -r soname; do
    [ -n "${soname}" ] || continue
    case "${soname}" in
      ld-linux-x86-64.so.2|libc.so.6|libm.so.6|libdl.so.2|libpthread.so.0|librt.so.1|libresolv.so.2|libutil.so.1)
        pkg="libc6" ;;
      libgcc_s.so.1)
        pkg="libgcc-s1 | libgcc1" ;;
      libgtk-3.so.0|libgdk-3.so.0)
        pkg="libgtk-3-0 | libgtk-3-0t64" ;;
      libgdk_pixbuf-2.0.so.0)
        pkg="libgdk-pixbuf-2.0-0 | libgdk-pixbuf-2.0-0t64" ;;
      libglib-2.0.so.0|libgio-2.0.so.0|libgobject-2.0.so.0)
        pkg="libglib2.0-0 | libglib2.0-0t64" ;;
      libcairo.so.2)
        pkg="libcairo2" ;;
      libdbus-1.so.3)
        pkg="libdbus-1-3" ;;
      libsoup-3.0.so.0)
        pkg="libsoup-3.0-0" ;;
      libjavascriptcoregtk-4.1.so.0)
        pkg="libjavascriptcoregtk-4.1-0" ;;
      libwebkit2gtk-4.1.so.0)
        pkg="libwebkit2gtk-4.1-0" ;;
      *)
        fail "biblioteca direta sem mapeamento em Depends: ${soname}" ;;
    esac
    local dup=0
    if [ "${#deps[@]}" -gt 0 ]; then
      for i in "${!deps[@]}"; do
        if [ "${deps[$i]}" = "${pkg}" ]; then
          dup=1
          break
        fi
      done
    fi
    [ "${dup}" = "1" ] || deps+=("${pkg}")
  done < <(readelf -d "${bin}" 2>/dev/null | sed -n 's/.*(NEEDED).*\[\(.*\)\]/\1/p')
  [ "${#deps[@]}" -gt 0 ] || fail "não foi possível ler DT_NEEDED de ${bin}"
  for dep in "${deps[@]}"; do
    joined="${joined:+${joined}, }${dep}"
  done
  printf '%s\n' "${joined}"
}

if [ "${1:-}" != "--skip-build" ]; then
  # shellcheck disable=SC1090
  [ -f "${HOME}/.local/bin/livecore-build-env" ] && source "${HOME}/.local/bin/livecore-build-env"
  info "Compilando release..."
  (cd "${ROOT}" && cargo build --release)
fi
if [ -z "${RCLONE_BIN}" ]; then
  if [ -x "${ROOT}/packaging/rclone" ]; then
    RCLONE_BIN="${ROOT}/packaging/rclone"
  elif [ -x "/opt/wallpcore-manager/rclone" ]; then
    RCLONE_BIN="/opt/wallpcore-manager/rclone"
  elif command -v rclone >/dev/null 2>&1; then
    RCLONE_BIN="$(command -v rclone)"
  fi
fi
command -v readelf >/dev/null || fail "readelf (binutils) não encontrado"
[ -x "${BIN}" ] || fail "binário release não encontrado: ${BIN}"
[ -f "${ICON}" ] || fail "ícone não encontrado: ${ICON}"
[ -n "${RCLONE_BIN}" ] && [ -x "${RCLONE_BIN}" ] || fail "rclone não encontrado; defina RCLONE_BIN=/caminho/para/rclone"
[ -f "${RCLONE_COPYRIGHT}" ] || fail "copyright do rclone não encontrado; defina RCLONE_COPYRIGHT=/caminho/copyright"
command -v dpkg-deb >/dev/null || fail "dpkg-deb não encontrado"
command -v gpg >/dev/null || fail "gpg não encontrado"

LIB_DEPENDS="$(needed_depends "${BIN}")"
# Bibliotecas compartilhadas vêm sempre do sistema (Depends acima), nunca do .deb.
# Ferramentas de runtime usadas pelo app: fusermount3 (FUSE), gio/gsettings
# (libglib2.0-bin), lsblk (util-linux) e xdg-open (xdg-utils).
DEPENDS="${LIB_DEPENDS}, libsecret-1-0, fuse3, libglib2.0-bin, util-linux, xdg-utils, curl"

BUILD="$(mktemp -d "${TMPDIR:-/tmp}/wallpcore-deb.XXXXXX")"
trap 'rm -rf "${BUILD}"' EXIT
PKG="${BUILD}/pkg"

mkdir -p "${PKG}/DEBIAN" \
  "${PKG}/opt/wallpcore-manager" \
  "${PKG}/usr/bin" \
  "${PKG}/usr/share/applications" \
  "${PKG}/usr/share/metainfo" \
  "${PKG}/usr/share/doc/${PKG_NAME}" \
  "${PKG}/usr/share/pixmaps" \
  "${PKG}/usr/share/wallpcore-manager/extension/wpcore-video@wpcore"

for size in 16 24 32 48 64 128 256 512; do
  mkdir -p "${PKG}/usr/share/icons/hicolor/${size}x${size}/apps"
  cp -f "${ICON}" "${PKG}/usr/share/icons/hicolor/${size}x${size}/apps/${APP}.png"
done
mkdir -p "${PKG}/usr/share/icons/hicolor/scalable/apps"
cp -f "${ROOT}/crates/wpcore-manager/ui/logo.svg" "${PKG}/usr/share/icons/hicolor/scalable/apps/${APP}.svg"
cp -f "${ICON}" "${PKG}/usr/share/pixmaps/${APP}.png"

install -m 0755 "${BIN}" "${PKG}/opt/wallpcore-manager/${APP}"
install -m 0755 "${RCLONE_BIN}" "${PKG}/opt/wallpcore-manager/rclone"
ln -sf "/opt/wallpcore-manager/${APP}" "${PKG}/usr/bin/${APP}"

# Recursos da extensão GNOME (também embutidos no binário, instalados em runtime).
cp -f "${ROOT}/crates/wpcore-manager/resources/extension/metadata.json" \
  "${PKG}/usr/share/wallpcore-manager/extension/wpcore-video@wpcore/metadata.json"
cp -f "${ROOT}/crates/wpcore-manager/resources/extension/extension.js" \
  "${PKG}/usr/share/wallpcore-manager/extension/wpcore-video@wpcore/extension.js"
install -m 0755 "${ROOT}/packaging/setup-ftps-dynamic.sh" \
  "${PKG}/usr/share/wallpcore-manager/setup-ftps-dynamic.sh"

cat > "${PKG}/usr/share/applications/${APP}.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Wallpcore Manager V1.4
Name[pt_BR]=Wallpcore Manager V1.4
GenericName=Gerenciador de arquivos e wallpapers
Comment=Gerenciador de arquivos com wallpapers de imagem e vídeo (GNOME/mpv)
Exec=/opt/wallpcore-manager/${APP} %U
TryExec=/opt/wallpcore-manager/${APP}
Icon=${APP}
Terminal=false
StartupWMClass=${APP}
Categories=Utility;FileTools;DesktopSettings;AudioVideo;
Keywords=wallpaper;fundo;video;arquivos;files;mpv;gnome;
StartupNotify=true
EOF

cat > "${PKG}/usr/share/metainfo/com.wallpcore.manager.metainfo.xml" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<component type="desktop-application">
  <id>com.wallpcore.manager</id>
  <metadata_license>MIT</metadata_license>
  <project_license>MIT</project_license>
  <name>Wallpcore Manager V1.4</name>
  <summary>Gerenciador de arquivos e wallpapers para Linux</summary>
  <description>
    <p>Wallpcore Manager V1.4 reúne um gerenciador de arquivos completo (lixeira, abas por
    categoria, miniaturas, busca, rede local P2P, nuvem) e recursos de papel de parede
    (imagem e vídeo no GNOME Shell via extensão D-Bus + mpv).</p>
    <p>Interface com painéis retráteis, prévia de mídia com tela cheia, conversão rápida
    de áudio/vídeo, compactação/extração de arquivos, temas e atalhos configuráveis.</p>
  </description>
  <launchable type="desktop-id">${APP}.desktop</launchable>
  <provides><binary>${APP}</binary></provides>
  <releases>
    <release version="${VERSION}" date="2026-12-29">
      <description><p>Wallpcore Manager V1.4: barra de endereço editável com breadcrumb clicável, menu de contexto de imagens/vídeos com Abrir / Abrir com... / Aplicar wallpaper, duplo clique abrindo no aplicativo padrão, dica de Enter para aplicar wallpaper, remoção da pré-visualização em tela cheia no menu de contexto e atualizações integradas pelo GitHub Releases (verificação automática em intervalo de 1, 7 ou 30 dias, download com barra de progresso 0–100%, instalação via PolicyKit, pausar e não atualizar). O .deb usa as bibliotecas compartilhadas do sistema declaradas em Depends (sem embutir .so) e scripts de manutenção que não alteram bibliotecas nem o shell do usuário; mantém a sincronização real de contas em nuvem com rclone embutido e a extensão GNOME v9.</p></description>
    </release>
  </releases>
  <content_rating type="oars-1.11"/>
</component>
EOF

cat > "${PKG}/usr/share/doc/${PKG_NAME}/copyright" <<EOF
Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Upstream-Name: Wallpcore Manager
Upstream-Contact: ${MAINTAINER}
Source: https://github.com/Solmus/Wallpcore-Manager

Files: *
Copyright: 2026 ${MAINTAINER}
License: MIT
 Permission is hereby granted, free of charge, to any person obtaining a copy
 of this software and associated documentation files (the "Software"), to deal
 in the Software without restriction, including without limitation the rights
 to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 copies of the Software, and to permit persons to whom the Software is
 furnished to do so, subject to the following conditions:
 The above copyright notice and this permission notice shall be included in all
 copies or substantial portions of the Software.
 THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 SOFTWARE.
EOF
cp -f "${ROOT}/README.md" "${PKG}/usr/share/doc/${PKG_NAME}/README.md" 2>/dev/null || true
cp -f "${RCLONE_COPYRIGHT}" "${PKG}/usr/share/doc/${PKG_NAME}/copyright-rclone"

INSTALLED_SIZE="$(du -sk "${PKG}" | awk '{print $1}')"
cat > "${PKG}/DEBIAN/control" <<EOF
Package: ${PKG_NAME}
Version: ${VERSION}
Section: utils
Priority: optional
Architecture: ${ARCH}
Installed-Size: ${INSTALLED_SIZE}
Depends: ${DEPENDS}
Recommends: mpv | mplayer, ffmpeg, zip, unzip, p7zip-full, util-linux, gnome-shell-extension-prefs, xdg-utils
Suggests: rar, gnome-shell
Maintainer: ${MAINTAINER}
Homepage: https://github.com/Solmus/Wallpcore-Manager
Description: Wallpcore Manager V1.4 — gerenciador de arquivos e wallpapers
 Gerenciador de arquivos moderno com wallpapers de imagem e vídeo no GNOME
 (extensão wpcore-video@wpcore + mpv), lixeira gerenciável, abas por categoria,
 miniaturas, prévia com tela cheia, conversão de áudio/vídeo (ffmpeg),
 compactação/extração, rede local P2P com pareamento e contas em nuvem reais
 (Google Drive, OneDrive, Dropbox, Nextcloud/ownCloud e WebDAV via rclone embutido).
EOF

# Scripts de manutenção: apenas atualizam caches de menu/ícones do pacote.
# Não removem nem alteram bibliotecas do sistema e não interferem na conta ou
# no shell do usuário.
cat > "${PKG}/DEBIAN/postinst" <<'EOF'
#!/bin/sh
# Wallpcore Manager V1.4 — postinst (apenas caches XDG do pacote).
set -e
if [ "$1" = "configure" ]; then
  update-desktop-database /usr/share/applications >/dev/null 2>&1 || true
  gtk-update-icon-cache -q -f -t /usr/share/icons/hicolor >/dev/null 2>&1 || true
fi
exit 0
EOF
cat > "${PKG}/DEBIAN/postrm" <<'EOF'
#!/bin/sh
# Wallpcore Manager V1.4 — postrm (apenas caches XDG do pacote).
set -e
if [ "$1" = "remove" ] || [ "$1" = "purge" ]; then
  update-desktop-database /usr/share/applications >/dev/null 2>&1 || true
  gtk-update-icon-cache -q -f -t /usr/share/icons/hicolor >/dev/null 2>&1 || true
fi
exit 0
EOF
chmod 0755 "${PKG}/DEBIAN/postinst" "${PKG}/DEBIAN/postrm"
find "${PKG}" -type d -exec chmod 0755 {} +

# Garantia: o .deb não empacota nenhuma biblioteca compartilhada.
if find "${PKG}" -type f \( -name '*.so' -o -name '*.so.*' \) | grep -q .; then
  fail "o .deb não deve empacotar bibliotecas compartilhadas (.so)"
fi

mkdir -p "${DIST}" "${KEYS}"
info "Empacotando ${OUT}..."
if command -v fakeroot >/dev/null 2>&1; then
  fakeroot dpkg-deb --build --root-owner-group "${PKG}" "${OUT}" >/dev/null 2>&1
else
  dpkg-deb --build --root-owner-group "${PKG}" "${OUT}" >/dev/null
fi

info "Assinando (GPG detached, chave ${KEY_ID})..."
gpg --batch --yes --local-user "${KEY_ID}" --armor --detach-sign --output "${OUT}.asc" "${OUT}"

# SHA256SUMS + assinatura destacada (inclui o AppImage da mesma versão, se existir)
(
  cd "${DIST}"
  {
    [ -f "${PKG_NAME}_${VERSION}_${ARCH}.deb" ] && sha256sum "${PKG_NAME}_${VERSION}_${ARCH}.deb"
    [ -f "${APPIMAGE_BASE}" ] && sha256sum "${APPIMAGE_BASE}"
  } > SHA256SUMS.tmp
  mv -f SHA256SUMS.tmp SHA256SUMS
)
gpg --batch --yes --local-user "${KEY_ID}" --armor --detach-sign --output "${DIST}/SHA256SUMS.asc" "${DIST}/SHA256SUMS"

info "Exportando chave pública..."
gpg --batch --yes --armor --export "${KEY_FPR}" > "${KEYS}/wallpcore-signing-key.asc"
cat > "${KEYS}/SIGNING-KEY.txt" <<EOF
Wallpcore Manager V1.4 — chave de assinatura
Titular : ${MAINTAINER}
Key ID  : ${KEY_ID}
Fingerprint: ${KEY_FPR}
Algoritmo: ed25519 (assinatura) / cv25519 (criptografia)
Criada  : 2026-12-21

Arquivos assinados em dist/:
  ${PKG_NAME}_${VERSION}_${ARCH}.deb
  ${PKG_NAME}_${VERSION}_${ARCH}.deb.asc   (assinatura destacada do .deb)
  ${APPIMAGE_BASE} (+ .asc, quando gerado por packaging/build-appimage.sh)
  SHA256SUMS
  SHA256SUMS.asc

Verificação:
  gpg --import keys/wallpcore-signing-key.asc
  gpg --verify dist/${PKG_NAME}_${VERSION}_${ARCH}.deb.asc dist/${PKG_NAME}_${VERSION}_${ARCH}.deb
  (cd dist && sha256sum -c SHA256SUMS && gpg --verify SHA256SUMS.asc SHA256SUMS)
EOF

info "Verificando pacote..."
dpkg-deb --info "${OUT}" | sed -n '1,22p'
info "Conteúdo:"
dpkg-deb --contents "${OUT}" | awk '{print "  " $6}' | head -40
gpg --verify "${OUT}.asc" "${OUT}" 2>&1 | grep -E "Good signature|assinatura" | head -2 || true
(cd "${DIST}" && sha256sum -c SHA256SUMS)
info "Pronto: ${OUT} ($(du -h "${OUT}" | awk '{print $1}'))"
