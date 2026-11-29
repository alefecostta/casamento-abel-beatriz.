#!/usr/bin/env bash
# Mostra o IP da VPS, o endereço do site e se está tudo funcionando.
# Uso (dentro da pasta do site):  ./deploy/status.sh
cd "$(dirname "$0")/.." || exit 1

ok()   { printf '  \033[1;32m✓\033[0m %s\n' "$1"; }
bad()  { printf '  \033[1;31m✕\033[0m %s\n' "$1"; }
info() { printf '  %s\n' "$1"; }

IP="$(curl -fsS -4 --max-time 5 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')"
DOMAIN="$(grep -hoP 'server_name\s+\K[^;]+' /etc/nginx/sites-enabled/casamento 2>/dev/null | tr ' ' '\n' | grep -v '^_$' | grep -v '^www\.' | head -1)"

printf '\n\033[1;35mEndereços\033[0m\n'
info "IP da VPS:  $IP"
info "Pelo IP:    http://$IP/"
if [ -n "$DOMAIN" ]; then
  info "Domínio:    https://$DOMAIN/"
  info "Painel:     https://$DOMAIN/adminconsole"
else
  info "Painel:     http://$IP/adminconsole"
  info "(nenhum domínio configurado no Nginx)"
fi

printf '\n\033[1;35mVerificação\033[0m\n'
if command -v pm2 >/dev/null 2>&1 && pm2 describe casamento 2>/dev/null | grep -q online; then
  ok "Site ligado no PM2"
else
  bad "Site desligado no PM2  →  rode: pm2 start server.js --name casamento"
fi

if curl -fsS -o /dev/null --max-time 5 http://127.0.0.1:3000/; then ok "Servidor responde na porta 3000"; else bad "Servidor não responde na porta 3000  →  veja: pm2 logs casamento"; fi

if systemctl is-active --quiet nginx; then ok "Nginx ligado"; else bad "Nginx desligado  →  rode: systemctl start nginx"; fi

if [ -n "$DOMAIN" ]; then
  DNS_IP="$(getent ahostsv4 "$DOMAIN" | awk '{print $1; exit}')"
  if [ "$DNS_IP" = "$IP" ]; then ok "Domínio $DOMAIN aponta para esta VPS ($IP)"; else bad "Domínio $DOMAIN aponta para ${DNS_IP:-nada}, mas a VPS é $IP  →  ajuste o registro A no DNS"; fi

  if curl -fsS -o /dev/null --max-time 8 "http://$DOMAIN/"; then ok "http://$DOMAIN abre"; else bad "http://$DOMAIN não abre"; fi

  if curl -fsS -o /dev/null --max-time 8 "https://$DOMAIN/"; then
    ok "https://$DOMAIN abre (certificado válido)"
  else
    bad "https://$DOMAIN não abre  →  rode: certbot --nginx -d $DOMAIN -d www.$DOMAIN --redirect"
  fi
fi
echo
