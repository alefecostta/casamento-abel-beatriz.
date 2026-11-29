# Abel & Beatriz — Site do Casamento 💍

Site do casamento de Abel & Beatriz, com painel de administração em `/adminconsole`.

- **Site:** `https://SEU-DOMINIO/`
- **Painel:** `https://SEU-DOMINIO/adminconsole` (entra com senha)

No painel dá para:

- **Produtos:** adicionar, editar, duplicar e excluir presentes (nome, categoria, valor e foto).
- **Confirmações:** ver quem confirmou presença, com pessoas confirmadas, quem vai e quem não vai, respostas por dia, recados, busca, filtros e exportação para planilha.
- **Hospedagem** e **Beleza:** adicionar, editar, reordenar e excluir as sugestões de hospedagem e as maquiadoras/cabeleireiras, além dos textos de cada seção.
- **Fotos:** trazer para o servidor as fotos do Casar.com e dos produtos, e remover fotos da galeria.
- **Pagamento e backup:** chave PIX, link do Casar.com, baixar e restaurar backup.

## Arquivos

| Arquivo | O que é |
|---|---|
| `index.html`, `app.js`, `default-data.js` | O site |
| `admin.html` | O painel `/adminconsole` |
| `server.js` | Servidor (Node.js, sem dependências) |
| `LIGAR-SITE.bat` | Liga o site no Windows com dois cliques |
| `deploy/atualizar.sh` | Atualiza a VPS com a versão do GitHub |
| `deploy/nginx-casamento.conf` | Exemplo de Nginx para o domínio |

Estes ficam **só no servidor** e nunca vão para o GitHub (estão no `.gitignore`):

| Arquivo | O que guarda |
|---|---|
| `admin-senha.txt` | Senha do painel |
| `saved-data.json` | Conteúdo do site (textos, produtos, PIX) |
| `rsvps.json` | Confirmações de presença |
| `uploads/` | Fotos enviadas ou importadas |

> ⚠️ Nunca coloque a senha real neste repositório.

## Rodar no computador

Precisa do [Node.js](https://nodejs.org) 18 ou mais novo.

- **Windows:** dois cliques em `LIGAR-SITE.bat`.
- **Qualquer sistema:** `node server.js`

Abra `http://localhost:3000`. A senha do painel aparece no terminal e fica em `admin-senha.txt`.

## Colocar na VPS (só na primeira vez)

**Jeito rápido:** entre na VPS como root (`ssh root@IP-DA-VPS`) e rode:

```bash
bash <(curl -fsSL "https://raw.githubusercontent.com/alefecostta/casamento-abel-beatriz./main/deploy/instalar-vps.sh")
```

O script instala tudo, pede a senha do painel e deixa o site no ar pelo IP. Com domínio já apontando para a VPS, coloque o domínio no final do comando (`... instalar-vps.sh") meudominio.com.br`) para ativar também o HTTPS.

**Passo a passo manual:**

Exemplo para Ubuntu/Debian, como usuário com `sudo`:

```bash
# 1. Node.js 20, Git, Nginx e PM2
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs git nginx
sudo npm install -g pm2

# 2. Baixar o site
git clone "https://github.com/alefecostta/casamento-abel-beatriz." ~/casamento
cd ~/casamento

# 3. Definir a senha do painel (troque pela sua)
echo "SUA-SENHA-AQUI" > admin-senha.txt
chmod 600 admin-senha.txt

# 4. Ligar o site e deixar ligado mesmo depois de reiniciar a VPS
HOST=127.0.0.1 TRUST_PROXY=1 pm2 start server.js --name casamento
pm2 save
pm2 startup   # rode o comando que ele mostrar

# 5. Domínio + HTTPS
sudo cp deploy/nginx-casamento.conf /etc/nginx/sites-available/casamento
sudo nano /etc/nginx/sites-available/casamento   # troque SEU-DOMINIO.com.br
sudo ln -s /etc/nginx/sites-available/casamento /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d SEU-DOMINIO.com.br -d www.SEU-DOMINIO.com.br
```

Antes do passo 5, o domínio precisa apontar (registro A) para o IP da VPS.

### Levar os dados do computador para a VPS

O que você editou no painel do seu computador fica em `saved-data.json`, `rsvps.json` e `uploads/`. Para levar tudo para a VPS (rode no seu computador, dentro da pasta do site):

```bash
scp -r saved-data.json rsvps.json uploads USUARIO@IP-DA-VPS:~/casamento/
```

Depois, na VPS: `pm2 restart casamento`.

## Atualizar o site (dia a dia)

**Produtos, fotos, PIX e confirmações** são editados no `/adminconsole` e salvos direto no servidor. Não precisa de GitHub para isso.

**Mudanças no código** (layout, textos fixos, novas funções):

1. Altere os arquivos e envie para o GitHub (`git push`, ou edite pelo próprio site do GitHub).
2. Na VPS, dentro de `~/casamento`, rode:

```bash
./deploy/atualizar.sh
```

O script baixa a versão nova e reinicia o site. Os dados do servidor não são apagados.

## Ver o endereço e o status do site

Na VPS, dentro de `~/casamento`:

```bash
./deploy/status.sh
```

Mostra o IP da VPS, o endereço do site e do painel, e confere se o servidor, o Nginx, o domínio e o HTTPS estão funcionando.

## Backup

Os dados ficam só na VPS. Faça cópia de vez em quando:

- pelo painel: **Pagamento e backup → Baixar backup**, e **Confirmações → Exportar planilha**;
- ou na VPS: `tar czf ~/backup-casamento-$(date +%F).tgz -C ~/casamento saved-data.json rsvps.json uploads admin-senha.txt`

## Configurações do servidor

| Variável | Para quê |
|---|---|
| `PORT` | Porta (padrão `3000`) |
| `HOST` | Use `127.0.0.1` na VPS com Nginx, para o site só ser acessado pelo domínio |
| `TRUST_PROXY` | Use `1` atrás do Nginx (HTTPS e limite de tentativas de login corretos) |
| `ADMIN_PASSWORD` | Senha do painel (tem prioridade sobre `admin-senha.txt`) |

O código anterior (versão com GitHub Pages + Planilha Google) continua no histórico do repositório.
