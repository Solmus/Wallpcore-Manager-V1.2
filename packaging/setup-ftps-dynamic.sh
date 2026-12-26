#!/usr/bin/env bash
# Configura FTPS (TLS explícito) no vsftpd com certificado dinâmico:
# - gera certificado com IP atual + nome mDNS/Avahi do PC (ex.: gamer.local)
# - regenera automaticamente quando o IP muda (NetworkManager + systemd)
#
# Uso:
#   sudo packaging/setup-ftps-dynamic.sh --install     # tudo automático (FTP + FTPS)
#   sudo packaging/setup-ftps-dynamic.sh --only-ftps   # só FTPS (bloqueia FTP simples)
#   sudo packaging/setup-ftps-dynamic.sh --status      # mostra IP, nome, certificado e serviço
# Modo chamado pelos gatilhos do sistema (sem parâmetros):
#   sudo /usr/local/sbin/wpcore-ftps-cert              # atualiza certificado se o IP mudou
set -euo pipefail
export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

CERT="/etc/ssl/certs/vsftpd.pem"
KEY="/etc/ssl/private/vsftpd.key"
CONF="/etc/vsftpd.conf"
HELPER="/usr/local/sbin/wpcore-ftps-cert"
DISPATCHER="/etc/NetworkManager/dispatcher.d/50-wpcore-ftps-cert"
DROPIN_DIR="/etc/systemd/system/vsftpd.service.d"

hostname_clean() {
  local raw
  raw="$(cat /etc/hostname 2>/dev/null || hostname 2>/dev/null || true)"
  printf '%s' "$raw" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9-]/-/g; s/^-*//; s/-*$//'
}

detect_ip() {
  local ip=""
  if command -v ip >/dev/null 2>&1; then
    ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src"){print $(i+1); exit}}' || true)"
  fi
  if [ -z "$ip" ]; then
    ip="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  fi
  printf '%s' "$ip"
}

HOST="$(hostname_clean)"
MDNS=""
[ -n "$HOST" ] && MDNS="${HOST}.local"

cert_ok() {
  local ip="$1" san
  [ -s "$CERT" ] && [ -s "$KEY" ] || return 1
  san="$(openssl x509 -in "$CERT" -noout -ext subjectAltName 2>/dev/null || true)"
  printf '%s' "$san" | tr ',' '\n' | sed 's/^[[:space:]]*//' | grep -Fxq "IP Address:${ip}" || return 1
  if [ -n "$HOST" ]; then
    printf '%s' "$san" | tr ',' '\n' | sed 's/^[[:space:]]*//' | grep -Fxq "DNS:${MDNS}" || return 1
    printf '%s' "$san" | tr ',' '\n' | sed 's/^[[:space:]]*//' | grep -Fxq "DNS:${HOST}" || return 1
  fi
  return 0
}

generate_cert() {
  local ip="$1" san
  san="IP:${ip},IP:127.0.0.1"
  if [ -n "$HOST" ]; then
    san="${san},DNS:${MDNS},DNS:${HOST}"
  fi
  install -d -m 0755 "$(dirname "$CERT")" "$(dirname "$KEY")"
  umask 077
  openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
    -keyout "$KEY" -out "$CERT" \
    -subj "/CN=${ip}" \
    -addext "subjectAltName=${san}" \
    -addext "keyUsage=digitalSignature,keyEncipherment" \
    -addext "extendedKeyUsage=serverAuth" >/dev/null 2>&1
  chmod 600 "$KEY"
  chmod 644 "$CERT"
}

refresh_cert() {
  local ip
  ip="$(detect_ip)"
  if [ -z "$ip" ]; then
    echo "wpcore-ftps-cert: nenhum IP local detectado; mantendo certificado atual."
    return 0
  fi
  if cert_ok "$ip"; then
    echo "wpcore-ftps-cert: certificado OK para ${ip} (${MDNS:-sem mDNS})."
    return 0
  fi
  generate_cert "$ip"
  echo "wpcore-ftps-cert: certificado atualizado para ${ip} (${MDNS:-sem mDNS})."
}

install_setup() {
  local force_ftps="${1:-0}"
  if [ "$(id -u)" -ne 0 ]; then
    echo "ERRO: execute com sudo: sudo $0 --install" >&2
    exit 1
  fi
  if ! command -v openssl >/dev/null 2>&1 || ! command -v vsftpd >/dev/null 2>&1; then
    echo "Instalando dependências (vsftpd/openssl)..."
    if command -v apt-get >/dev/null 2>&1; then
      apt-get update -qq || true
      DEBIAN_FRONTEND=noninteractive apt-get install -y vsftpd openssl
    else
      echo "ERRO: instale vsftpd e openssl manualmente." >&2
      exit 1
    fi
  fi
  command -v python3 >/dev/null || { echo "ERRO: python3 não encontrado" >&2; exit 1; }
  [ -f "$CONF" ] || { echo "ERRO: $CONF não encontrado" >&2; exit 1; }

  cp -n "$CONF" "${CONF}.bak.wpcore" 2>/dev/null || true
  install -m 0755 "$0" "$HELPER"

  python3 - "$CONF" "$force_ftps" <<'PY'
import sys
from pathlib import Path

path = Path(sys.argv[1])
force = "YES" if sys.argv[2] == "1" else "NO"
desired = {
    "ssl_enable": "YES",
    "allow_anon_ssl": "NO",
    "force_local_logins_ssl": force,
    "force_local_data_ssl": force,
    # O vsftpd 3.0.5 aceita ssl_tlsv11/ssl_tlsv12/ssl_tlsv13 (sem "_" antes do número).
    "ssl_tlsv1": "NO",
    "ssl_tlsv11": "NO",
    "ssl_tlsv12": "YES",
    "ssl_tlsv13": "YES",
    "ssl_sslv2": "NO",
    "ssl_sslv3": "NO",
    "require_ssl_reuse": "NO",
    "rsa_cert_file": "/etc/ssl/certs/vsftpd.pem",
    "rsa_private_key_file": "/etc/ssl/private/vsftpd.key",
    "write_enable": "YES",
    "pasv_enable": "YES",
    "pasv_min_port": "40000",
    "pasv_max_port": "40100",
}
# Nomes errados de versões anteriores do script (o vsftpd recusa e não inicia).
legacy_invalid = {"ssl_tlsv1_1", "ssl_tlsv1_2", "ssl_tlsv1_3"}
lines = path.read_text().splitlines()
seen = set()
out = []
for line in lines:
    stripped = line.strip()
    key = None
    if stripped and not stripped.startswith("#") and "=" in stripped:
        k = stripped.split("=", 1)[0].strip()
        if k in desired:
            key = k
        elif k in legacy_invalid:
            continue
    if key is not None:
        if key in seen:
            continue
        seen.add(key)
        out.append(f"{key}={desired[key]}")
    else:
        out.append(line)
for key, value in desired.items():
    if key not in seen:
        out.append(f"{key}={value}")
path.write_text("\n".join(out) + "\n")
PY

  mkdir -p "$DROPIN_DIR"
  cat > "${DROPIN_DIR}/10-wpcore-cert.conf" <<'EOF'
[Service]
ExecStartPre=/usr/local/sbin/wpcore-ftps-cert
EOF

  mkdir -p "$(dirname "$DISPATCHER")"
  cat > "$DISPATCHER" <<'EOF'
#!/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
case "$2" in
  up|dhcp4-change|connectivity-change)
    /usr/local/sbin/wpcore-ftps-cert >/dev/null 2>&1 || true
    if systemctl is-active --quiet vsftpd.service; then
      systemctl restart vsftpd.service || true
    fi
    ;;
esac
EOF
  chmod 0755 "$DISPATCHER"
  chown root:root "$DISPATCHER" "$HELPER" "${DROPIN_DIR}/10-wpcore-cert.conf"

  refresh_cert
  systemctl daemon-reload
  systemctl enable vsftpd.service >/dev/null 2>&1 || true
  systemctl restart vsftpd.service
  sleep 0.3

  if ! systemctl is-active --quiet vsftpd.service; then
    echo "ERRO: o vsftpd não iniciou. Últimas mensagens do serviço:" >&2
    journalctl -u vsftpd.service -n 15 --no-pager >&2 || true
    exit 1
  fi

  if command -v ufw >/dev/null 2>&1; then
    if ufw status 2>/dev/null | grep -q '^Status: active'; then
      ufw allow 21/tcp >/dev/null 2>&1 || true
      ufw allow 40000:40100/tcp >/dev/null 2>&1 || true
      echo "UFW ativo: portas 21/tcp e 40000:40100/tcp liberadas."
    fi
  fi

  echo
  echo "FTPS configurado automaticamente."
  echo "  IP atual:     $(detect_ip)"
  echo "  Nome mDNS:    ${MDNS:-(sem nome)}"
  echo "  Serviço:      $(systemctl is-active vsftpd.service 2>/dev/null || true)"
  echo "  Modo:         $([ "$force_ftps" = "1" ] && echo 'somente FTPS (FTP simples bloqueado)' || echo 'FTP + FTPS')"
  echo -n "  Certificado:  "
  openssl x509 -in "$CERT" -noout -subject -ext subjectAltName 2>/dev/null | tr '\n' ' ' | sed 's/  */ /g'
  echo
  echo
  echo "No tablet/app FTP use:"
  echo "  Tipo: FTPS (TLS explícito / AUTH TLS) · Porta: 21 · Usuário: unity · senha do Ubuntu"
  echo "  Host: $(detect_ip)  (ou ${MDNS} se o app do tablet resolver mDNS)"
  echo "  Aceite o certificado autoassinado no primeiro acesso."
  echo
  echo "Se o IP mudar, o certificado será regenerado e o vsftpd reiniciado automaticamente."
  echo "Status a qualquer momento: sudo $HELPER --status (ou $0 --status)"
}

print_status() {
  echo "IP atual:     $(detect_ip)"
  echo "Nome mDNS:    ${MDNS:-(sem nome)}"
  echo "Serviço:      $(systemctl is-active vsftpd.service 2>/dev/null || true)"
  if [ -s "$CERT" ]; then
    echo -n "Certificado: "
    openssl x509 -in "$CERT" -noout -subject -ext subjectAltName 2>/dev/null | tr '\n' ' ' | sed 's/  */ /g'
    echo
    if cert_ok "$(detect_ip)"; then
      echo "Certificado cobre o IP atual: SIM"
    else
      echo "Certificado cobre o IP atual: NAO (rode sem argumentos ou reinicie o vsftpd para atualizar)"
    fi
  else
    echo "Certificado: ainda não gerado"
  fi
}

case "${1:-}" in
  --install|--auto)
    install_setup 0
    ;;
  --only-ftps)
    install_setup 1
    ;;
  --status)
    print_status
    ;;
  -h|--help)
    sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'
    ;;
  "")
    refresh_cert
    ;;
  *)
    echo "Opção desconhecida: $1 (use --install, --only-ftps, --status ou --help)" >&2
    exit 2
    ;;
esac
