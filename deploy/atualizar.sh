#!/usr/bin/env bash
# Atualiza o site na VPS com a versão mais recente do GitHub.
# Uso (dentro da pasta do site):  ./deploy/atualizar.sh
set -euo pipefail

cd "$(dirname "$0")/.."

echo "→ Baixando a versão mais recente do GitHub..."
git pull --ff-only

echo "→ Reiniciando o site..."
if pm2 describe casamento >/dev/null 2>&1; then
  pm2 restart casamento --update-env
else
  HOST=127.0.0.1 TRUST_PROXY=1 pm2 start server.js --name casamento
  pm2 save
fi

echo "✓ Site atualizado."
