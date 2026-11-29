#!/usr/bin/env bash
# Instala (ou reinstala) o site do casamento numa VPS Ubuntu/Debian.
#
# Uso, logado como root na VPS:
#   bash <(curl -fsSL "https://raw.githubusercontent.com/alefecostta/casamento-abel-beatriz./main/deploy/instalar-vps.sh")
#
# Com domínio (já apontando para o IP da VPS):
#   bash <(curl -fsSL "https://raw.githubusercontent.com/alefecostta/casamento-abel-beatriz./main/deploy/instalar-vps.sh") meudominio.com.br
set -euo pipefail

REPO="https://github.com/alefecostta/casamento-abel-beatriz."
DIR="${CASAMENTO_DIR:-$HOME/casamento}"
DOMAIN="${1:-}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Rode como root (ou com sudo)."
  exit 1
fi

step() { printf '\n\033[1;35m→ %s\033[0m\n' "$1"; }

step "Instalando pacotes do sistema (git, nginx, curl)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git nginx ca-certificates

if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  step "Instalando Node.js 20"
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
echo "Node $(node -v)"

if ! command -v pm2 >/dev/null 2>&1; then
  step "Instalando PM2 (mantém o site ligado)"
  npm install -g pm2
fi

step "Baixando o site do GitHub em $DIR"
if [ -d "$DIR/.git" ]; then
  git -C "$DIR" pull --ff-only
else
  git clone "$REPO" "$DIR"
fi
cd "$DIR"
chmod +x deploy/*.sh

if [ ! -s admin-senha.txt ] && [ -z "${ADMIN_PASSWORD:-}" ]; then
  step "Senha do painel /adminconsole"
  while :; do
    read -rsp "Digite a senha do painel: " PW </dev/tty; echo
    read -rsp "Repita a senha: " PW2 </dev/tty; echo
    if [ -n "$PW" ] && [ "$PW" = "$PW2" ]; then break; fi
    echo "As senhas não conferem ou estão vazias. Tente de novo."
  done
  umask 077
  printf '%s\n' "$PW" > admin-senha.txt
  unset PW PW2
fi
chmod 600 admin-senha.txt 2>/dev/null || true

step "Ligando o site com PM2"
if pm2 describe casamento >/dev/null 2>&1; then
  HOST=127.0.0.1 TRUST_PROXY=1 pm2 restart casamento --update-env
else
  HOST=127.0.0.1 TRUST_PROXY=1 pm2 start server.js --name casamento
fi
pm2 save
pm2 startup systemd -u root --hp /root >/dev/null 2>&1 || true

step "Configurando o Nginx"
SERVER_NAME="${DOMAIN:-_}"
if [ -n "$DOMAIN" ]; then SERVER_NAME="$DOMAIN www.$DOMAIN"; fi
cat > /etc/nginx/sites-available/casamento <<NGINX
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name $SERVER_NAME;

    client_max_body_size 60m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
    }
}
NGINX
ln -sf /etc/nginx/sites-available/casamento /etc/nginx/sites-enabled/casamento
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx
systemctl reload nginx

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  step "Liberando HTTP/HTTPS no firewall"
  ufw allow OpenSSH >/dev/null
  ufw allow 'Nginx Full' >/dev/null
fi

if [ -n "$DOMAIN" ]; then
  step "Ativando HTTPS para $DOMAIN"
  apt-get install -y certbot python3-certbot-nginx
  certbot --nginx -d "$DOMAIN" -d "www.$DOMAIN" || echo "Não foi possível ativar o HTTPS agora. Confira se o domínio aponta para este IP e rode: certbot --nginx -d $DOMAIN -d www.$DOMAIN"
fi

sleep 1
if curl -fsS -o /dev/null http://127.0.0.1:3000/; then
  IP="$(curl -fsS -4 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
  BASE="http://$IP"
  [ -n "$DOMAIN" ] && BASE="https://$DOMAIN"
  printf '\n\033[1;32m✓ Site no ar!\033[0m\n'
  echo "  Site:   $BASE/"
  echo "  Painel: $BASE/adminconsole"
  echo
  echo "Para atualizar depois de enviar mudanças ao GitHub:"
  echo "  cd $DIR && ./deploy/atualizar.sh"
else
  echo "O site não respondeu. Veja o erro com: pm2 logs casamento"
  exit 1
fi
