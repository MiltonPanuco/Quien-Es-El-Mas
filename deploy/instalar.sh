#!/usr/bin/env bash
# Se ejecuta DENTRO de la máquina virtual (Ubuntu). Lo llama subir.ps1.
# Uso: sudo bash instalar.sh IP_PUBLICA
set -euo pipefail

IP="${1:?Falta la IP pública}"
DOMINIO="${IP//./-}.sslip.io"   # nombre gratuito que apunta a la IP; permite usar HTTPS
ORIGEN="$(cd "$(dirname "$0")/.." && pwd)"

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y nodejs npm caddy

id juego >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin juego
mkdir -p /opt/juego /var/lib/juego
cp -r "$ORIGEN"/{server.js,preguntas.json,package.json,package-lock.json,public} /opt/juego/
(cd /opt/juego && npm ci --omit=dev)
chown -R juego:juego /var/lib/juego
chmod 700 /var/lib/juego

cat > /etc/systemd/system/juego.service <<EOF
[Unit]
Description=Quien es el mas
After=network.target

[Service]
User=juego
WorkingDirectory=/opt/juego
ExecStart=/usr/bin/node server.js
Environment=PORT=3000 BIND=127.0.0.1 DATA_DIR=/var/lib/juego PUBLIC_URL=https://$DOMINIO
Restart=always
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/juego

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/caddy/Caddyfile <<EOF
$DOMINIO {
    encode gzip
    reverse_proxy 127.0.0.1:3000
}
EOF

# Las imágenes de Ubuntu en Oracle traen el firewall cerrado además de la red virtual.
for puerto in 80 443; do
  iptables -C INPUT -p tcp --dport "$puerto" -j ACCEPT 2>/dev/null || iptables -I INPUT -p tcp --dport "$puerto" -j ACCEPT
done
command -v netfilter-persistent >/dev/null && netfilter-persistent save

systemctl daemon-reload
systemctl enable juego caddy
systemctl restart juego caddy

sleep 2
CLAVE="$(node -p "require('/var/lib/juego/config.json').key")"
echo
echo "  Pantalla principal:  https://$DOMINIO/host?k=$CLAVE"
echo "  Amigos (QR):         https://$DOMINIO"
echo "  Anfitrión (celular): https://$DOMINIO/?k=$CLAVE"
