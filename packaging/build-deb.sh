#!/usr/bin/env bash
# Gera o pacote .deb do Wallpcore Manager V1.2, assina com GPG e cria SHA256SUMS.
# Uso: packaging/build-deb.sh [--skip-build]
# Requer: cargo (com ~/.local/bin/livecore-build-env), dpkg-deb, gpg.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
APP="wallpcore-manager"
VERSION="1.2.2"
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
RCLONE_BIN="${RCLONE_BIN:-}"
RCLONE_COPYRIGHT="${RCLONE_COPYRIGHT:-/usr/share/doc/rclone/copyright}"

info() { printf '[build-deb] %s\n' "$*"; }
fail() { printf '[build-deb] ERRO: %s\n' "$*" >&2; exit 1; }

if [ "${1:-}" != "--skip-build" ]; then
  # shellcheck disable=SC1090
  [ -f "${HOME}/.local/bin/livecore-build-env" ] && source "${HOME}/.local/bin/livecore-build-env"
  info "Compilando release..."
  (cd "${ROOT}" && cargo build --release)
fi
if [ -z "${RCLONE_BIN}" ]; then
  if [ -x "${ROOT}/packaging/rclone" ]; then
    RCLONE_BIN="${ROOT}/packaging/rclone"
  elif command -v rclone >/dev/null 2>&1; then
    RCLONE_BIN="$(command -v rclone)"
  fi
fi
[ -x "${BIN}" ] || fail "binário release não encontrado: ${BIN}"
[ -f "${ICON}" ] || fail "ícone não encontrado: ${ICON}"
[ -n "${RCLONE_BIN}" ] && [ -x "${RCLONE_BIN}" ] || fail "rclone não encontrado; defina RCLONE_BIN=/caminho/para/rclone"
[ -f "${RCLONE_COPYRIGHT}" ] || fail "copyright do rclone não encontrado; defina RCLONE_COPYRIGHT=/caminho/copyright"
command -v dpkg-deb >/dev/null || fail "dpkg-deb não encontrado"
command -v gpg >/dev/null || fail "gpg não encontrado"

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
Name=Wallpcore Manager V1.2
Name[pt_BR]=Wallpcore Manager V1.2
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
  <name>Wallpcore Manager V1.2</name>
  <summary>Gerenciador de arquivos e wallpapers para Linux</summary>
  <description>
    <p>Wallpcore Manager V1.2 reúne um gerenciador de arquivos completo (lixeira, abas por
    categoria, miniaturas, busca, rede local P2P, nuvem) e recursos de papel de parede
    (imagem e vídeo no GNOME Shell via extensão D-Bus + mpv).</p>
    <p>Interface com painéis retráteis, prévia de mídia com tela cheia, conversão rápida
    de áudio/vídeo, compactação/extração de arquivos, temas e atalhos configuráveis.</p>
  </description>
  <launchable type="desktop-id">${APP}.desktop</launchable>
  <provides><binary>${APP}</binary></provides>
  <releases>
    <release version="${VERSION}" date="2026-12-26">
      <description><p>Sincronização real de contas em nuvem com rclone embutido: adicione Google Drive, OneDrive, Dropbox, Nextcloud/ownCloud e WebDAV, navegue e gerencie os arquivos das contas dentro do app, com montagem automática, desmontagem e remoção. Contas do GNOME Contas online (gvfs) que expõem arquivos continuam disponíveis; no GNOME 50 as contas Google do gvfs são explicadas com orientação para conectar pelo rclone. Preserva a interface da v1.2.1 (menus clássicos, tema claro padrão, contraste automático, fundo personalizado, escala, painel direito recolhido, pastas sem contorno e navegação por setas/TAB), a extensão GNOME v9, detecção MTP/PTP/AFC e tutoriais de conexões.</p></description>
    </release>
  </releases>
  <content_rating type="oars-1.1"/>
</component>
EOF

cat > "${PKG}/usr/share/doc/${PKG_NAME}/copyright" <<EOF
Format: https://www.debian.org/doc/packaging-manuals/copyright-format/1.0/
Upstream-Name: Wallpcore Manager
Upstream-Contact: ${MAINTAINER}
Source: https://github.com/Solmus/Wallpcore-Manager-V1.2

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
Depends: libgtk-3-0, libwebkit2gtk-4.1-0, libjavascriptcoregtk-4.1-0, libsoup-3.0-0, libsecret-1-0, fuse3
Recommends: mpv | mplayer, ffmpeg, zip, unzip, p7zip-full, util-linux, gnome-shell-extension-prefs, xdg-utils
Suggests: rar, gnome-shell
Maintainer: ${MAINTAINER}
Homepage: https://github.com/Solmus/Wallpcore-Manager-V1.2
Description: Wallpcore Manager V1.2 — gerenciador de arquivos e wallpapers
 Gerenciador de arquivos moderno com wallpapers de imagem e vídeo no GNOME
 (extensão wpcore-video@wpcore + mpv), lixeira gerenciável, abas por categoria,
 miniaturas, prévia com tela cheia, conversão de áudio/vídeo (ffmpeg),
 compactação/extração, rede local P2P com pareamento e contas em nuvem reais
 (Google Drive, OneDrive, Dropbox, Nextcloud/ownCloud e WebDAV via rclone embutido).
EOF

cat > "${PKG}/DEBIAN/postinst" <<EOF
#!/bin/sh
set -e
if [ "\$1" = "configure" ]; then
  update-desktop-database /usr/share/applications >/dev/null 2>&1 || true
  gtk-update-icon-cache -q -f -t /usr/share/icons/hicolor >/dev/null 2>&1 || true
fi
exit 0
EOF
cat > "${PKG}/DEBIAN/postrm" <<EOF
#!/bin/sh
set -e
if [ "\$1" = "remove" ] || [ "\$1" = "purge" ]; then
  update-desktop-database /usr/share/applications >/dev/null 2>&1 || true
  gtk-update-icon-cache -q -f -t /usr/share/icons/hicolor >/dev/null 2>&1 || true
fi
exit 0
EOF
chmod 0755 "${PKG}/DEBIAN/postinst" "${PKG}/DEBIAN/postrm"
find "${PKG}" -type d -exec chmod 0755 {} +

mkdir -p "${DIST}" "${KEYS}"
info "Empacotando ${OUT}..."
fakeroot dpkg-deb --build --root-owner-group "${PKG}" "${OUT}" >/dev/null 2>&1 || \
  dpkg-deb --build --root-owner-group "${PKG}" "${OUT}" >/dev/null

info "Assinando (GPG detached, chave ${KEY_ID})..."
gpg --batch --yes --local-user "${KEY_ID}" --armor --detach-sign --output "${OUT}.asc" "${OUT}"
gpg --batch --yes --local-user "${KEY_ID}" --armor --detach-sign --output "${OUT}.sha256.asc" "${OUT}" 2>/dev/null || true

# SHA256SUMS + assinatura destacada
(cd "${DIST}" && sha256sum "$(basename "${OUT}")" > SHA256SUMS)
gpg --batch --yes --local-user "${KEY_ID}" --armor --detach-sign --output "${DIST}/SHA256SUMS.asc" "${DIST}/SHA256SUMS"
# Remove assinatura redundante do .deb (o .asc ao lado é a assinatura canônica)
rm -f "${OUT}.sha256.asc"

info "Exportando chave pública..."
gpg --batch --yes --armor --export "${KEY_FPR}" > "${KEYS}/wallpcore-signing-key.asc"
cat > "${KEYS}/SIGNING-KEY.txt" <<EOF
Wallpcore Manager V1.2 — chave de assinatura
Titular : ${MAINTAINER}
Key ID  : ${KEY_ID}
Fingerprint: ${KEY_FPR}
Algoritmo: ed25519 (assinatura) / cv25519 (criptografia)
Criada  : 2026-12-21

Arquivos assinados em dist/:
  ${PKG_NAME}_${VERSION}_${ARCH}.deb
  ${PKG_NAME}_${VERSION}_${ARCH}.deb.asc   (assinatura destacada do .deb)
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
