#!/usr/bin/env bash
# Gera o AppImage portável do Wallpcore Manager V1.3.
#
# O AppImage é AUTOCONTIDO: empacota o binário, o rclone embutido e todas as
# bibliotecas/recursos de runtime (GTK/WebKitGTK/GStreamer/GIO/gdk-pixbuf/GLib)
# necessários para rodar sem depender das versões do Ubuntu usadas no build.
# Ficam de fora apenas bibliotecas-base do sistema (glibc, libstdc++/libgcc_s
# e drivers de vídeo: libGL/libEGL/libdrm/libgbm/libvulkan etc.).
#
# O AppImage NÃO instala nada e NÃO modifica bibliotecas, arquivos do sistema
# nem o shell do usuário; caches de runtime vão para ~/.cache/wallpcore-manager.
#
# Uso: packaging/build-appimage.sh [--skip-build]
# Requer: cargo, readelf (binutils), curl ou wget, gpg (para assinatura).
# O appimagetool-x86_64.AppImage é baixado automaticamente para o cache do
# usuário (ou defina APPIMAGETOOL=/caminho/AppRun extraído).
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
APP="wallpcore-manager"
VERSION="1.3.0"
ARCH="x86_64"
MULTIARCH="x86_64-linux-gnu"
PKG_NAME="wallpcore-manager"
MAINTAINER="Flavio Tiago Solai <solai_music@hotmail.com>"
KEY_ID="44F0A0811A1D35BC"
DIST="${ROOT}/dist"
KEYS="${ROOT}/keys"
BIN="${ROOT}/target/release/${APP}"
ICON="${ROOT}/crates/wpcore-manager/icons/icon.png"
OUT="${DIST}/${APP}_${VERSION}_${ARCH}.AppImage"
DEB_BASE="${PKG_NAME}_${VERSION}_amd64.deb"
RCLONE_BIN="${RCLONE_BIN:-}"
RCLONE_COPYRIGHT="${RCLONE_COPYRIGHT:-}"
if [ -z "${RCLONE_COPYRIGHT}" ]; then
  for cand in /usr/share/doc/rclone/copyright /usr/share/doc/wallpcore-manager/copyright-rclone; do
    [ -f "${cand}" ] && { RCLONE_COPYRIGHT="${cand}"; break; }
  done
fi
APPIMAGETOOL_URL="https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage"
PATCHELF_URL="https://github.com/NixOS/patchelf/releases/download/0.19.3/patchelf-0.19.3-x86_64.tar.gz"
TOOL_CACHE="${XDG_CACHE_HOME:-${HOME}/.cache}/wallpcore-build"

info() { printf '[build-appimage] %s\n' "$*"; }
fail() { printf '[build-appimage] ERRO: %s\n' "$*" >&2; exit 1; }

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
for cmd in readelf ldd gpg mksquashfs python3; do
  command -v "${cmd}" >/dev/null || fail "${cmd} não encontrado"
done
[ -x "${BIN}" ] || fail "binário release não encontrado: ${BIN}"
[ -f "${ICON}" ] || fail "ícone não encontrado: ${ICON}"
[ -n "${RCLONE_BIN}" ] && [ -x "${RCLONE_BIN}" ] || fail "rclone não encontrado; defina RCLONE_BIN=/caminho/para/rclone"
[ -f "${RCLONE_COPYRIGHT}" ] || fail "copyright do rclone não encontrado; defina RCLONE_COPYRIGHT=/caminho/copyright"

BUILD="$(mktemp -d "${TMPDIR:-/tmp}/wallpcore-appimage.XXXXXX")"
trap 'rm -rf "${BUILD}"' EXIT
APPDIR="${BUILD}/AppDir"
LIBDIR="${APPDIR}/usr/lib/${MULTIARCH}"
mkdir -p "${APPDIR}/usr/bin" "${LIBDIR}" \
  "${APPDIR}/usr/share/applications" \
  "${APPDIR}/usr/share/metainfo" \
  "${APPDIR}/usr/share/icons/hicolor/256x256/apps" \
  "${APPDIR}/usr/share/doc/${PKG_NAME}" \
  "${APPDIR}/usr/share/glib-2.0/schemas" \
  "${APPDIR}/usr/share/wallpcore-manager/extension/wpcore-video@wpcore"

info "Copiando binários e recursos..."
install -m 0755 "${BIN}" "${APPDIR}/usr/bin/${APP}"
install -m 0755 "${RCLONE_BIN}" "${APPDIR}/usr/bin/rclone"

# Ferramentas auxiliares do WebKitGTK (sandbox) e patchelf (para RPATH dos
# loaders do glycin, cujo ambiente é limpo pelo próprio glycin).
for helper in /usr/bin/xdg-dbus-proxy /usr/bin/bwrap; do
  [ -x "${helper}" ] || fail "ferramenta necessária não encontrada: ${helper}"
  install -m 0755 "${helper}" "${APPDIR}/usr/bin/$(basename "${helper}")"
done
if command -v patchelf >/dev/null 2>&1; then
  PATCHELF="$(command -v patchelf)"
else
  PATCHELF_DIR="${TOOL_CACHE}/patchelf-0.19.3"
  PATCHELF="${PATCHELF_DIR}/bin/patchelf"
  if [ -z "${PATCHELF:-}" ] || [ ! -x "${PATCHELF}" ]; then
    PATCHELF=""
    if [ -n "${PATCHELF_BIN:-}" ] && [ -x "${PATCHELF_BIN}" ]; then
      PATCHELF="${PATCHELF_BIN}"
    else
      for cand in \
        "${HOME}/.local/share/livecore-build/tools/patchelf/patchelf" \
        "${HOME}/.local/share/livecore-build/tools/patchelf/bin/patchelf"; do
        [ -x "${cand}" ] && { PATCHELF="${cand}"; break; }
      done
    fi
  fi
  if [ -z "${PATCHELF}" ] || [ ! -x "${PATCHELF}" ]; then
    info "Baixando patchelf para ${TOOL_CACHE}..."
    mkdir -p "${TOOL_CACHE}" "${BUILD}/patchelf-dl"
    if command -v curl >/dev/null 2>&1; then
      curl -L --fail --retry 3 -sS -o "${BUILD}/patchelf-dl/patchelf.tar.gz" "${PATCHELF_URL}"
    elif command -v wget >/dev/null 2>&1; then
      wget -q -O "${BUILD}/patchelf-dl/patchelf.tar.gz" "${PATCHELF_URL}"
    else
      fail "curl/wget não encontrado para baixar patchelf (defina PATCHELF_BIN ou patchelf no PATH)"
    fi
    mkdir -p "${PATCHELF_DIR}"
    tar -xzf "${BUILD}/patchelf-dl/patchelf.tar.gz" -C "${PATCHELF_DIR}"
    PATCHELF="${PATCHELF_DIR}/bin/patchelf"
  fi
fi
[ -x "${PATCHELF}" ] || fail "patchelf não encontrado/executável: ${PATCHELF}"

# Recursos da extensão GNOME e script auxiliar (não são instalados no sistema;
# ficam apenas dentro do AppImage, como no .deb).
cp -f "${ROOT}/crates/wpcore-manager/resources/extension/metadata.json" \
  "${APPDIR}/usr/share/wallpcore-manager/extension/wpcore-video@wpcore/metadata.json"
cp -f "${ROOT}/crates/wpcore-manager/resources/extension/extension.js" \
  "${APPDIR}/usr/share/wallpcore-manager/extension/wpcore-video@wpcore/extension.js"
install -m 0755 "${ROOT}/packaging/setup-ftps-dynamic.sh" \
  "${APPDIR}/usr/share/wallpcore-manager/setup-ftps-dynamic.sh"

install -m 0644 "${ICON}" "${APPDIR}/${APP}.png"
install -m 0644 "${ICON}" "${APPDIR}/usr/share/icons/hicolor/256x256/apps/${APP}.png"
cp -f "${ICON}" "${APPDIR}/usr/share/icons/hicolor/256x256/apps/${APP}.png"
ln -s "${APP}.png" "${APPDIR}/.DirIcon"

cat > "${APPDIR}/${APP}.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Wallpcore Manager V1.3
Name[pt_BR]=Wallpcore Manager V1.3
GenericName=Gerenciador de arquivos e wallpapers
Comment=Gerenciador de arquivos com wallpapers de imagem e vídeo (GNOME/mpv)
Exec=${APP} %U
TryExec=${APP}
Icon=${APP}
Terminal=false
StartupWMClass=${APP}
Categories=Utility;FileTools;DesktopSettings;AudioVideo;
Keywords=wallpaper;fundo;video;arquivos;files;mpv;gnome;
StartupNotify=true
EOF
cp -f "${APPDIR}/${APP}.desktop" "${APPDIR}/usr/share/applications/${APP}.desktop"

cat > "${APPDIR}/usr/share/metainfo/com.wallpcore.manager.appdata.xml" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<component type="desktop-application">
  <id>com.wallpcore.manager</id>
  <metadata_license>MIT</metadata_license>
  <project_license>MIT</project_license>
  <name>Wallpcore Manager V1.3</name>
  <summary>Gerenciador de arquivos e wallpapers para Linux</summary>
  <description>
    <p>Wallpcore Manager V1.3 reúne um gerenciador de arquivos completo (lixeira, abas por
    categoria, miniaturas, busca, rede local P2P, nuvem) e recursos de papel de parede
    (imagem e vídeo no GNOME Shell via extensão D-Bus + mpv).</p>
  </description>
  <launchable type="desktop-id">${APP}.desktop</launchable>
  <provides><binary>${APP}</binary></provides>
  <releases>
    <release version="${VERSION}" date="2026-12-26"/>
  </releases>
  <content_rating type="oars-1.1"/>
</component>
EOF

cp -f "${ROOT}/README.md" "${APPDIR}/usr/share/doc/${PKG_NAME}/README.md" 2>/dev/null || true
cp -f "${RCLONE_COPYRIGHT}" "${APPDIR}/usr/share/doc/${PKG_NAME}/copyright-rclone"

# ---------------------------------------------------------------------------
# Bibliotecas compartilhadas: empacota tudo, exceto a base do sistema.
# ---------------------------------------------------------------------------
is_excluded_lib() {
  local name="$1"
  case "${name}" in
    # glibc / loader / NSS (base do sistema)
    ld-linux*|linux-vdso*|libc.so.*|libm.so.*|libdl.so.*|libpthread.so.*|librt.so.*|libresolv.so.*|libutil.so.*|libnsl.so.*|libanl.so.*|libmvec.so.*|libBrokenLocale.so.*|libthread_db.so.*|libnss_*.so.*)
      return 0 ;;
    # runtime C/C++ do sistema
    libstdc++.so.*|libgcc_s.so.*)
      return 0 ;;
    # drivers / pilhas de vídeo do sistema (precisam casar com o kernel/GPU)
    libGL.so.*|libGLX.so.*|libGLX_*.so.*|libGLdispatch.so.*|libOpenGL.so.*|libEGL.so.*|libEGL_*.so.*|libGLESv1_CM.so.*|libGLESv2.so.*|libGLES*.so.*|libdrm.so.*|libdrm_*.so.*|libgbm.so.*|libglapi.so.*|libvulkan.so.*|libnvidia*.so.*|libcuda.so.*|libOpenCL.so.*|libvdpau*.so.*|libva.so.*|libva-*.so.*)
      return 0 ;;
    *)
      return 1 ;;
  esac
}

declare -A SEEN_LIBS=()
scan_elf() {
  local file="$1" strict="${2:-0}" line path name unresolved
  [ -f "${file}" ] || fail "arquivo não encontrado para ldd: ${file}"
  unresolved="$(ldd "${file}" 2>/dev/null | grep 'not found' || true)"
  if [ -n "${unresolved}" ] && [ "${strict}" = "1" ]; then
    fail "dependência ausente em $(basename "${file}"): ${unresolved}"
  fi
  while IFS= read -r line; do
    case "${line}" in
      *"=> not found"*) continue ;;
      *"=> /"*)
        path="${line#*=> }"
        path="${path%% (*}"
        ;;
      /*)
        path="${line%% (*}"
        ;;
      *)
        continue
        ;;
    esac
    name="$(basename "${path}")"
    is_excluded_lib "${name}" && continue
    [ -n "${SEEN_LIBS[${name}]:-}" ] && continue
    [ -f "${path}" ] || continue
    SEEN_LIBS["${name}"]="${path}"
    cp -Lf "${path}" "${LIBDIR}/${name}"
    chmod 0644 "${LIBDIR}/${name}"
  done < <(ldd "${file}" 2>/dev/null || true)
}

info "Analisando dependências do binário principal..."
scan_elf "${BIN}" 1
scan_elf /usr/bin/xdg-dbus-proxy 1
scan_elf /usr/bin/bwrap 1

# WebKitGTK: bibliotecas, processos auxiliares (WebKitWebProcess etc.) e
# injected-bundle. O AppRun aponta WEBKIT_INJECTED_BUNDLE_PATH para a cópia
# empacotada e executa a partir do AppDir.
WK_SRC="/usr/lib/${MULTIARCH}/webkit2gtk-4.1"
[ -d "${WK_SRC}" ] || fail "WebKitGTK 4.1 não encontrado em ${WK_SRC}"
info "Empacotando WebKitGTK (processos auxiliares + injected-bundle)..."
cp -a "${WK_SRC}" "${LIBDIR}/"
rm -f "${LIBDIR}/webkit2gtk-4.1/MiniBrowser"
for helper in WebKitWebProcess WebKitNetworkProcess WebKitGPUProcess injected-bundle/libwebkit2gtkinjectedbundle.so; do
  [ -f "${WK_SRC}/${helper}" ] && scan_elf "${WK_SRC}/${helper}" 1
done

# O WebKitGTK 2.52 tem o diretório dos processos auxiliares compilado como
# caminho absoluto (/usr/lib/.../webkit2gtk-4.1), sem variável de ambiente que
# o sobrescreva. No AppImage, trocamos essas strings no libwebkit empacotado
# por caminhos RELATIVOS de mesmo tamanho; o AppRun faz `cd "$APPDIR"`, então
# WebKitWebProcess/WebKitNetworkProcess/WebKitGPUProcess saem do próprio
# AppImage em vez do sistema. O /usr do sistema nunca é tocado.
patch_webkit_relative_paths() {
  local lib="$1"
  python3 - "${lib}" <<'PY'
import sys
p = sys.argv[1]
data = bytearray(open(p, "rb").read())
needles = [
    (b"/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/injected-bundle/",
     b"usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/injected-bundle/"),
    (b"/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1",
     b"usr/lib/x86_64-linux-gnu/webkit2gtk-4.1"),
    (b"/usr/bin/xdg-dbus-proxy", b"usr/bin/xdg-dbus-proxy"),
    (b"/usr/bin/bwrap", b"usr/bin/bwrap"),
]
for full, rel in needles:
    idx = data.find(full)
    if idx < 0:
        continue
    count = data.count(full)
    if count != 1:
        raise SystemExit(f"patch WebKit: esperado 1 ocorrência de {full!r}, encontrado {count}")
    repl = rel + b"\0"
    if len(repl) != len(full):
        raise SystemExit("patch WebKit: tamanho incompatível")
    data[idx:idx + len(full)] = repl
open(p, "wb").write(data)
PY
}
patch_webkit_relative_paths "${LIBDIR}/libwebkit2gtk-4.1.so.0"

# Glycin (decodificador de imagens do WebKitGTK 2.52): bibliotecas + loaders
# externos (SVG/JPEG/PNG/HEIF/JXL...) + config. O glycin limpa o ambiente ao
# iniciar o loader, então cada loader recebe RPATH relativo para achar as
# bibliotecas empacotadas em usr/lib/x86_64-linux-gnu. As configs apontam para
# caminhos relativos (resolvidos a partir do AppDir, pois o AppRun faz cd).
GLYCIN_LIB="$(ls "${LIBDIR}"/libglycin-*.so.* 2>/dev/null | head -1 || true)"
if [ -n "${GLYCIN_LIB}" ] && [ -d /usr/libexec/glycin-loaders/2+ ]; then
  info "Empacotando loaders do glycin (imagens)..."
  mkdir -p "${APPDIR}/usr/libexec/glycin-loaders" "${APPDIR}/usr/share/glycin-loaders"
  cp -a /usr/libexec/glycin-loaders/2+ "${APPDIR}/usr/libexec/glycin-loaders/"
  chmod 0755 "${APPDIR}/usr/libexec/glycin-loaders" "${APPDIR}/usr/libexec/glycin-loaders/2+"
  for loader in /usr/libexec/glycin-loaders/2+/*; do
    [ -f "${loader}" ] || continue
    scan_elf "${loader}" 1
    dest="${APPDIR}/usr/libexec/glycin-loaders/2+/$(basename "${loader}")"
    chmod 0755 "${dest}"
    # DT_RPATH (e não RUNPATH) para que as dependências transitivas das
    # bibliotecas empacotadas também sejam resolvidas no AppDir, já que o
    # glycin limpa o ambiente (inclusive LD_LIBRARY_PATH) ao rodar o loader.
    "${PATCHELF}" --force-rpath --set-rpath '$ORIGIN/../../../lib/x86_64-linux-gnu' "${dest}"
  done
  if [ -d /usr/share/glycin-loaders/2+ ]; then
    cp -a /usr/share/glycin-loaders/2+ "${APPDIR}/usr/share/glycin-loaders/"
    chmod -R a+rX "${APPDIR}/usr/share/glycin-loaders"
    for conf in "${APPDIR}/usr/share/glycin-loaders/2+/conf.d/"*.conf; do
      [ -f "${conf}" ] || continue
      sed -i 's|^Exec=/usr/libexec/|Exec=usr/libexec/|' "${conf}"
    done
  fi

  # O glycin 2.1.5 (Ubuntu 26.04) detecta se o bwrap funciona executando
  # "bwrap" pelo PATH e procurando mensagens conhecidas de bloqueio. Dentro do
  # AppImage o bwrap não consegue montar o AppDir (ele só monta /usr do host),
  # então fornecemos um "bwrap" privado no PATH que informa o bloqueio; com
  # isso o glycin usa automaticamente o modo sem sandbox (NotSandboxed), sem
  # alterar nada do sistema. O bwrap real empacotado em usr/bin continua
  # disponível para o WebKit (que o chama por caminho relativo).
  mkdir -p "${APPDIR}/usr/libexec/wallpcore-glycin"
  cat > "${APPDIR}/usr/libexec/wallpcore-glycin/bwrap" <<'EOF'
#!/bin/sh
echo "bwrap: No permissions to create a new namespace" >&2
exit 1
EOF
  chmod 0755 "${APPDIR}/usr/libexec/wallpcore-glycin/bwrap"
fi

# Módulos GIO (TLS, proxy, volumes, dconf...)
GIO_SRC="/usr/lib/${MULTIARCH}/gio/modules"
if [ -d "${GIO_SRC}" ]; then
  info "Empacotando módulos GIO..."
  mkdir -p "${LIBDIR}/gio"
  cp -a "${GIO_SRC}" "${LIBDIR}/gio/modules"
  for mod in "${GIO_SRC}"/*.so; do
    [ -f "${mod}" ] && scan_elf "${mod}" 0
  done
fi

# Loaders do gdk-pixbuf (imagens SVG/WEBP/JPEG/PNG/etc.)
GDK_SRC="/usr/lib/${MULTIARCH}/gdk-pixbuf-2.0"
if [ -d "${GDK_SRC}" ]; then
  info "Empacotando loaders do gdk-pixbuf..."
  cp -a "${GDK_SRC}" "${LIBDIR}/"
  for loader in "${GDK_SRC}"/2.10.0/loaders/*.so; do
    [ -f "${loader}" ] && scan_elf "${loader}" 0
  done
  CACHE_FILE="${LIBDIR}/gdk-pixbuf-2.0/2.10.0/loaders.cache"
  if [ -f "${CACHE_FILE}" ]; then
    sed "s|/usr/lib/${MULTIARCH}|@APPDIR@/usr/lib/${MULTIARCH}|g" "${CACHE_FILE}" > "${CACHE_FILE}.in"
    rm -f "${CACHE_FILE}"
  fi
fi

# GStreamer (plugins de mídia + scanner)
GST_SRC="/usr/lib/${MULTIARCH}/gstreamer-1.0"
if [ -d "${GST_SRC}" ]; then
  info "Empacotando plugins do GStreamer..."
  cp -a "${GST_SRC}" "${LIBDIR}/"
  for plugin in "${GST_SRC}"/*.so; do
    [ -f "${plugin}" ] && scan_elf "${plugin}" 0
  done
fi
GST_SCANNER_SRC="/usr/lib/${MULTIARCH}/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner"
if [ -x "${GST_SCANNER_SRC}" ]; then
  mkdir -p "${LIBDIR}/gstreamer1.0/gstreamer-1.0"
  install -m 0755 "${GST_SCANNER_SRC}" "${LIBDIR}/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner"
  scan_elf "${GST_SCANNER_SRC}" 1
fi

# Módulos do GTK 3 (métodos de entrada e backends de impressão)
GTK_SRC="/usr/lib/${MULTIARCH}/gtk-3.0"
if [ -d "${GTK_SRC}" ]; then
  info "Empacotando módulos do GTK 3..."
  cp -a "${GTK_SRC}" "${LIBDIR}/"
  for mod in "${GTK_SRC}"/3.0.0/immodules/*.so "${GTK_SRC}"/3.0.0/printbackends/*.so; do
    [ -f "${mod}" ] && scan_elf "${mod}" 0
  done
  GTK_IM_CACHE="${LIBDIR}/gtk-3.0/3.0.0/immodules.cache"
  if [ -f "${GTK_IM_CACHE}" ]; then
    sed "s|/usr/lib/${MULTIARCH}|@APPDIR@/usr/lib/${MULTIARCH}|g" "${GTK_IM_CACHE}" > "${GTK_IM_CACHE}.in"
    rm -f "${GTK_IM_CACHE}"
  fi
fi

# Schemas GSettings (GTK/WebKit internos e consultas do app)
if [ -d /usr/share/glib-2.0/schemas ]; then
  info "Empacotando schemas GSettings..."
  cp -a /usr/share/glib-2.0/schemas/*.xml "${APPDIR}/usr/share/glib-2.0/schemas/" 2>/dev/null || true
  [ -f /usr/share/glib-2.0/schemas/gschemas.compiled ] && \
    cp -a /usr/share/glib-2.0/schemas/gschemas.compiled "${APPDIR}/usr/share/glib-2.0/schemas/"
  if command -v glib-compile-schemas >/dev/null 2>&1; then
    glib-compile-schemas "${APPDIR}/usr/share/glib-2.0/schemas" >/dev/null 2>&1 || true
  fi
fi

# ---------------------------------------------------------------------------
# AppRun: define o ambiente do AppImage em runtime (não escreve fora do cache
# do usuário; não altera o sistema).
# ---------------------------------------------------------------------------
cat > "${APPDIR}/AppRun" <<'EOF'
#!/bin/sh
# AppRun — Wallpcore Manager V1.3 (AppImage portável e autocontido)
# Usa as bibliotecas empacotadas em usr/lib/x86_64-linux-gnu; deixa glibc,
# libstdc++ e drivers de vídeo virem do sistema. Não modifica o sistema.
set -eu

SELF="$(readlink -f -- "$0" 2>/dev/null || printf '%s' "$0")"
HERE="$(CDPATH= cd -- "$(dirname -- "$SELF")" && pwd)"
: "${APPDIR:=$HERE}"
export APPDIR

MULTIARCH="$APPDIR/usr/lib/x86_64-linux-gnu"

export PATH="$APPDIR/usr/bin:$PATH"
export LD_LIBRARY_PATH="$MULTIARCH${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export XDG_DATA_DIRS="$APPDIR/usr/share:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"

# Caches de runtime do usuário (nunca no sistema).
CACHE_ROOT="${XDG_CACHE_HOME:-${HOME:-/tmp}/.cache}"
CACHE_DIR="$CACHE_ROOT/wallpcore-manager/appimage"
if ! mkdir -p "$CACHE_DIR" 2>/dev/null; then
  CACHE_DIR="${TMPDIR:-/tmp}/wallpcore-manager-$(id -u)-cache"
  mkdir -p "$CACHE_DIR"
fi
PREFIX_ESC="$(printf '%s' "$APPDIR" | sed 's/[&|\\]/\\&/g')"

# GLib / GIO
export GSETTINGS_SCHEMA_DIR="$APPDIR/usr/share/glib-2.0/schemas"
export GIO_MODULE_DIR="$MULTIARCH/gio/modules"

# gdk-pixbuf
export GDK_PIXBUF_MODULEDIR="$MULTIARCH/gdk-pixbuf-2.0/2.10.0/loaders"
if [ -f "$MULTIARCH/gdk-pixbuf-2.0/2.10.0/loaders.cache.in" ]; then
  sed "s|@APPDIR@|$PREFIX_ESC|g" "$MULTIARCH/gdk-pixbuf-2.0/2.10.0/loaders.cache.in" \
    > "$CACHE_DIR/gdk-pixbuf-loaders.cache"
  export GDK_PIXBUF_MODULE_FILE="$CACHE_DIR/gdk-pixbuf-loaders.cache"
fi

# GStreamer (plugins e scanner empacotados)
export GST_PLUGIN_PATH_1_0="$MULTIARCH/gstreamer-1.0"
export GST_PLUGIN_SYSTEM_PATH_1_0="$MULTIARCH/gstreamer-1.0"
export GST_PLUGIN_PATH="$MULTIARCH/gstreamer-1.0"
export GST_PLUGIN_SYSTEM_PATH="$MULTIARCH/gstreamer-1.0"
if [ -x "$MULTIARCH/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner" ]; then
  export GST_PLUGIN_SCANNER="$MULTIARCH/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner"
fi
export GST_REGISTRY="$CACHE_DIR/gstreamer-registry.bin"

# GTK 3 (immodules/printbackends empacotados)
export GTK_PATH="$MULTIARCH/gtk-3.0"
if [ -f "$MULTIARCH/gtk-3.0/3.0.0/immodules.cache.in" ]; then
  sed "s|@APPDIR@|$PREFIX_ESC|g" "$MULTIARCH/gtk-3.0/3.0.0/immodules.cache.in" \
    > "$CACHE_DIR/immodules.cache"
  export GTK_IM_MODULE_FILE="$CACHE_DIR/immodules.cache"
fi

# WebKitGTK (processos auxiliares + injected-bundle empacotados)
export WEBKIT_INJECTED_BUNDLE_PATH="$MULTIARCH/webkit2gtk-4.1/injected-bundle"

# Glycin (decodificador de imagens do WebKitGTK): usa os loaders/configs
# empacotados. O bwrap do glycin não consegue montar o AppDir (ele só monta
# /usr do host), então um "bwrap" privado primeiro no PATH faz a detecção do
# glycin concluir que o sandbox não está disponível; o glycin então roda os
# loaders diretamente, com as bibliotecas do próprio AppImage.
if [ -d "$APPDIR/usr/share/glycin-loaders" ]; then
  export GLYCIN_DATA_DIR="$APPDIR/usr/share"
  export PATH="$APPDIR/usr/libexec/wallpcore-glycin:$PATH"
fi

# O libwebkit empacotado foi ajustado para caminhos relativos dos processos
# auxiliares (usr/lib/.../webkit2gtk-4.1/WebKit*) e ferramentas do sandbox
# (usr/bin/bwrap, usr/bin/xdg-dbus-proxy); por isso executamos com o AppDir
# como diretório atual. O app resolve seus próprios caminhos por XDG.
cd "$APPDIR"
exec "$APPDIR/usr/bin/wallpcore-manager" "$@"
EOF
chmod 0755 "${APPDIR}/AppRun"

# Garantia: nenhuma biblioteca-base/driver de vídeo foi empacotada por engano.
for forbidden in "${LIBDIR}"/ld-linux* "${LIBDIR}"/libc.so.* "${LIBDIR}"/libstdc++.so.* \
  "${LIBDIR}"/libgcc_s.so.* "${LIBDIR}"/libGL.so.* "${LIBDIR}"/libEGL.so.* \
  "${LIBDIR}"/libdrm.so.* "${LIBDIR}"/libgbm.so.* "${LIBDIR}"/libvulkan.so.*; do
  [ -e "${forbidden}" ] && fail "biblioteca-base não deve entrar no AppImage: ${forbidden}"
done

# Todos os arquivos/diretórios do AppDir legíveis por qualquer usuário (o
# AppImage pode ser executado por outro UID diferente do que compilou).
chmod -R a+rX "${APPDIR}"

# appimagetool (usa cache local/conhecido ou baixa uma vez para o cache do usuário)
if [ -z "${APPIMAGETOOL:-}" ]; then
  TOOL_CACHE="${XDG_CACHE_HOME:-${HOME}/.cache}/wallpcore-build"
  for cand in \
    "${HOME}/.local/share/livecore-build/tools/appimagetool/appimagetool" \
    "${HOME}/.local/share/livecore-build/tools/appimagetool/AppRun"; do
    [ -x "${cand}" ] && { APPIMAGETOOL="${cand}"; break; }
  done
fi
if [ -z "${APPIMAGETOOL:-}" ]; then
  TOOL_CACHE="${XDG_CACHE_HOME:-${HOME}/.cache}/wallpcore-build"
  TOOL_IMG="${TOOL_CACHE}/appimagetool-x86_64.AppImage"
  if [ ! -x "${TOOL_IMG}" ]; then
    info "Baixando appimagetool para ${TOOL_IMG}..."
    mkdir -p "${TOOL_CACHE}"
    if command -v curl >/dev/null 2>&1; then
      curl -L --fail --retry 3 -sS -o "${TOOL_IMG}.tmp" "${APPIMAGETOOL_URL}"
    elif command -v wget >/dev/null 2>&1; then
      wget -q -O "${TOOL_IMG}.tmp" "${APPIMAGETOOL_URL}"
    else
      fail "curl/wget não encontrado para baixar o appimagetool (defina APPIMAGETOOL=/caminho/AppRun)"
    fi
    mv -f "${TOOL_IMG}.tmp" "${TOOL_IMG}"
    chmod 0755 "${TOOL_IMG}"
  fi
  mkdir -p "${BUILD}/appimagetool"
  (cd "${BUILD}/appimagetool" && "${TOOL_IMG}" --appimage-extract >/dev/null)
  APPIMAGETOOL="${BUILD}/appimagetool/squashfs-root/AppRun"
fi
[ -x "${APPIMAGETOOL}" ] || fail "appimagetool não encontrado/executável: ${APPIMAGETOOL}"

mkdir -p "${DIST}"
rm -f "${OUT}"
info "Empacotando ${OUT}..."
ARCH="${ARCH}" "${APPIMAGETOOL}" -n "${APPDIR}" "${OUT}"

info "Assinando (GPG detached, chave ${KEY_ID})..."
gpg --batch --yes --local-user "${KEY_ID}" --armor --detach-sign --output "${OUT}.asc" "${OUT}"

# SHA256SUMS + assinatura destacada (inclui o .deb da mesma versão, se existir)
mkdir -p "${KEYS}"
(
  cd "${DIST}"
  {
    [ -f "${DEB_BASE}" ] && sha256sum "${DEB_BASE}"
    [ -f "$(basename "${OUT}")" ] && sha256sum "$(basename "${OUT}")"
  } > SHA256SUMS.tmp
  mv -f SHA256SUMS.tmp SHA256SUMS
)
gpg --batch --yes --local-user "${KEY_ID}" --armor --detach-sign --output "${DIST}/SHA256SUMS.asc" "${DIST}/SHA256SUMS"

info "Verificando AppImage..."
file "${OUT}"
gpg --verify "${OUT}.asc" "${OUT}" 2>&1 | grep -E "Good signature|assinatura" | head -2 || true
(cd "${DIST}" && sha256sum -c SHA256SUMS)
info "Pronto: ${OUT} ($(du -h "${OUT}" | awk '{print $1}'))"
