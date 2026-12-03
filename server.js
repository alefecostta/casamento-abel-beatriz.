// Servidor do site de casamento Abel & Beatriz
// - Site público em  /
// - Painel de administração em  /adminconsole  (protegido por senha)
//
// Senha do admin: defina a variável de ambiente ADMIN_PASSWORD
// ou deixe o servidor gerar uma no arquivo admin-senha.txt na primeira execução.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || undefined; // na VPS com Nginx use HOST=127.0.0.1
const TRUST_PROXY = process.env.TRUST_PROXY === '1'; // ligue quando estiver atrás do Nginx
const DIR = __dirname;
const DATA_FILE = path.join(DIR, 'saved-data.json');
const RSVP_FILE = path.join(DIR, 'rsvps.json');
const PASSWORD_FILE = path.join(DIR, 'admin-senha.txt');
const UPLOAD_DIR = path.join(DIR, 'uploads');

const SESSION_COOKIE = 'adminSession';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 dias
const MAX_SAVE_BYTES = 60 * 1024 * 1024; // site com fotos embutidas pode ser grande
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024; // corpo JSON do upload (foto de até ~8 MB)
const MAX_SMALL_BYTES = 16 * 1024;
const MAX_RSVP_PEOPLE = 4; // limite de pessoas por confirmação de presença

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

// Somente estes arquivos podem ser baixados diretamente.
// (saved-data.json, rsvps.json, admin-senha.txt e server.js ficam protegidos)
const PUBLIC_FILES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/app.js': 'app.js',
  '/default-data.js': 'default-data.js',
  '/adminconsole': 'admin.html',
  '/adminconsole/': 'admin.html'
};

// ---------------------------------------------------------------------------
// Senha do admin
// ---------------------------------------------------------------------------
function loadAdminPassword() {
  if (process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim()) {
    return { password: process.env.ADMIN_PASSWORD.trim(), source: 'variável ADMIN_PASSWORD' };
  }
  if (fs.existsSync(PASSWORD_FILE)) {
    const pw = fs.readFileSync(PASSWORD_FILE, 'utf-8').trim();
    if (pw) return { password: pw, source: 'arquivo admin-senha.txt' };
  }
  const generated = crypto.randomBytes(9).toString('base64url');
  fs.writeFileSync(PASSWORD_FILE, generated + '\n', { encoding: 'utf-8', mode: 0o600 });
  return { password: generated, source: 'arquivo admin-senha.txt (gerada agora)' };
}

const ADMIN = loadAdminPassword();
const ADMIN_HASH = crypto.createHash('sha256').update(ADMIN.password).digest();

function passwordMatches(candidate) {
  const hash = crypto.createHash('sha256').update(String(candidate || '')).digest();
  return crypto.timingSafeEqual(hash, ADMIN_HASH);
}

// ---------------------------------------------------------------------------
// Sessões e limites de tentativas
// ---------------------------------------------------------------------------
const sessions = new Map(); // token -> expiresAt

function createSession() {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, Date.now() + SESSION_TTL_MS);
  return token;
}

function parseCookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > -1) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  });
  return out;
}

function isAdmin(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return false;
  const exp = sessions.get(token);
  if (!exp) return false;
  if (exp < Date.now()) {
    sessions.delete(token);
    return false;
  }
  return true;
}

function isHttps(req) {
  if (req.socket.encrypted) return true;
  return TRUST_PROXY && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function sessionCookie(req, token, maxAgeSec) {
  return [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSec}`,
    isHttps(req) ? 'Secure' : ''
  ]
    .filter(Boolean)
    .join('; ');
}

const rateBuckets = new Map(); // chave -> { count, resetAt }
function rateLimited(key, limit, windowMs) {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt < now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  bucket.count += 1;
  return bucket.count > limit;
}

function clientIp(req) {
  if (TRUST_PROXY) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return req.socket.remoteAddress || '?';
}

setInterval(() => {
  const now = Date.now();
  for (const [t, exp] of sessions) if (exp < now) sessions.delete(t);
  for (const [k, b] of rateBuckets) if (b.resetAt < now) rateBuckets.delete(k);
}, 10 * 60 * 1000).unref();

// ---------------------------------------------------------------------------
// Utilitários de arquivo e resposta
// ---------------------------------------------------------------------------
function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (e) {
    console.error(`Erro ao ler ${path.basename(file)}:`, e.message);
    return fallback;
  }
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmp, file);
}

function sendJson(res, status, obj, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(obj));
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Conteúdo grande demais'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

async function readJsonBody(req, maxBytes) {
  const type = String(req.headers['content-type'] || '');
  if (!type.includes('application/json')) {
    throw Object.assign(new Error('Envie JSON'), { status: 415 });
  }
  const raw = await readBody(req, maxBytes);
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw Object.assign(new Error('JSON inválido'), { status: 400 });
  }
}

function cleanText(value, max) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .trim()
    .slice(0, max);
}

// Confere os primeiros bytes para garantir que é mesmo uma imagem
function detectImage(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return '.jpg';
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return '.png';
  if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return '.webp';
  if (buf.length > 6 && /^GIF8[79]a$/.test(buf.slice(0, 6).toString())) return '.gif';
  return null;
}

// ---------------------------------------------------------------------------
// Download de imagens/páginas externas (usado para trazer fotos do Casar.com)
// ---------------------------------------------------------------------------
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function assertPublicHttps(urlStr) {
  let u;
  try {
    u = new URL(String(urlStr || ''));
  } catch (e) {
    throw Object.assign(new Error('Link inválido'), { status: 400 });
  }
  if (u.protocol !== 'https:') throw Object.assign(new Error('Use um link https://'), { status: 400 });
  const host = u.hostname.toLowerCase();
  const privateHost =
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.localhost') ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host.startsWith('[');
  if (privateHost) throw Object.assign(new Error('Endereço não permitido'), { status: 400 });
  return u;
}

async function fetchRemote(urlStr, maxBytes, accept) {
  const u = assertPublicHttps(urlStr);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  try {
    const resp = await fetch(u, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'User-Agent': BROWSER_UA, Accept: accept, 'Accept-Language': 'pt-BR,pt;q=0.9' }
    });
    if (!resp.ok) throw Object.assign(new Error(`O site respondeu ${resp.status}`), { status: 502 });
    const length = Number(resp.headers.get('content-length') || 0);
    if (length > maxBytes) throw Object.assign(new Error('Arquivo grande demais'), { status: 413 });
    const reader = resp.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        controller.abort();
        throw Object.assign(new Error('Arquivo grande demais'), { status: 413 });
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  } catch (err) {
    if (err.name === 'AbortError') throw Object.assign(new Error('O site demorou demais para responder'), { status: 504 });
    if (!err.status) throw Object.assign(new Error(`Não foi possível baixar: ${err.message}`), { status: 502 });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Fotos enviadas pelos noivos no Casar.com ficam em /dados/sitenoivos/...
function extractCasarPhotos(html) {
  const found = new Set();
  const re = /https?:\/\/[a-z0-9.-]*casar\.com\/[^"'\s)<>]*?\/dados\/sitenoivos\/[^"'\s)<>?]+\.(?:jpe?g|png|webp)/gi;
  let m;
  while ((m = re.exec(html))) {
    const original = new URL(m[0]);
    const idx = original.pathname.indexOf('/dados/sitenoivos/');
    found.add(`https://${original.hostname}${original.pathname.slice(idx)}`);
  }
  const rel = /["'(](\/dados\/sitenoivos\/[^"'\s)<>?]+\.(?:jpe?g|png|webp))/gi;
  while ((m = rel.exec(html))) found.add(`https://cdn-assets-legacy.casar.com${m[1]}`);
  return [...found];
}

// ---------------------------------------------------------------------------
// Rotas da API
// ---------------------------------------------------------------------------
async function handleApi(req, res, pathname) {
  const admin = isAdmin(req);

  // Conteúdo do site (público). RSVPs só aparecem para o admin.
  if (pathname === '/api/data' && req.method === 'GET') {
    const data = readJson(DATA_FILE, null);
    if (!data) {
      const base = { empty: true };
      if (admin) base.rsvpSubmissions = readJson(RSVP_FILE, []);
      return sendJson(res, 200, base);
    }
    data.rsvpSubmissions = admin ? readJson(RSVP_FILE, []) : [];
    return sendJson(res, 200, data);
  }

  // Salvar o site inteiro (somente admin)
  if (pathname === '/api/save' && req.method === 'POST') {
    if (!admin) return sendJson(res, 401, { ok: false, error: 'Faça login no /adminconsole para salvar.' });
    const body = await readJsonBody(req, MAX_SAVE_BYTES);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return sendJson(res, 400, { ok: false, error: 'Dados inválidos' });
    }
    const current = readJson(DATA_FILE, null);
    const currentRev = current && Number(current._rev) ? Number(current._rev) : 0;
    if (body._rev !== undefined && Number(body._rev) !== currentRev) {
      return sendJson(res, 409, {
        ok: false,
        conflict: true,
        currentRev,
        error: 'O site foi alterado em outra janela. Recarregue para ver a versão mais recente.'
      });
    }
    delete body.rsvpSubmissions; // RSVPs ficam em rsvps.json
    delete body.empty;
    body._rev = currentRev + 1;
    body._savedAt = new Date().toISOString();
    writeJsonAtomic(DATA_FILE, body);
    return sendJson(res, 200, { ok: true, rev: body._rev, savedAt: body._savedAt });
  }

  // Confirmação de presença (público)
  if (pathname === '/api/rsvp' && req.method === 'POST') {
    if (rateLimited(`rsvp:${clientIp(req)}`, 15, 10 * 60 * 1000)) {
      return sendJson(res, 429, { ok: false, error: 'Muitas respostas seguidas. Tente novamente em alguns minutos.' });
    }
    const body = await readJsonBody(req, MAX_SMALL_BYTES);
    const attendance = body.attendance === 'Sim' ? 'Sim' : body.attendance === 'Não' ? 'Não' : '';
    const message = cleanText(body.message, 1000);
    // Um nome por pessoa, no máximo MAX_RSVP_PEOPLE por resposta
    const guests = (Array.isArray(body.guests) ? body.guests : [body.name])
      .map(g => cleanText(g, 100).replace(/\s+/g, ' '))
      .filter(Boolean);
    if (guests.length > MAX_RSVP_PEOPLE) {
      return sendJson(res, 400, { ok: false, error: `Cada resposta pode ter no máximo ${MAX_RSVP_PEOPLE} pessoas.` });
    }
    const name = guests[0] || '';
    if (!name || !attendance) return sendJson(res, 400, { ok: false, error: 'Informe o nome de cada pessoa e a resposta.' });
    const count = Array.isArray(body.guests) ? guests.length : Math.min(MAX_RSVP_PEOPLE, Math.max(1, parseInt(body.count, 10) || 1));
    const entry = {
      id: Date.now() * 1000 + crypto.randomInt(1000),
      name,
      count,
      guests,
      attendance,
      message,
      createdAt: new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
      createdAtIso: new Date().toISOString()
    };
    const list = readJson(RSVP_FILE, []);
    list.unshift(entry);
    writeJsonAtomic(RSVP_FILE, list);
    return sendJson(res, 200, { ok: true, entry });
  }

  // Login / logout / status
  if (pathname === '/api/admin/login' && req.method === 'POST') {
    if (rateLimited(`login:${clientIp(req)}`, 8, 15 * 60 * 1000)) {
      return sendJson(res, 429, { ok: false, error: 'Muitas tentativas. Aguarde 15 minutos.' });
    }
    const body = await readJsonBody(req, MAX_SMALL_BYTES);
    if (!passwordMatches(body.password)) {
      return sendJson(res, 401, { ok: false, error: 'Senha incorreta.' });
    }
    const token = createSession();
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, token, SESSION_TTL_MS / 1000) });
  }

  if (pathname === '/api/admin/logout' && req.method === 'POST') {
    const token = parseCookies(req)[SESSION_COOKIE];
    if (token) sessions.delete(token);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
  }

  if (pathname === '/api/admin/me' && req.method === 'GET') {
    return sendJson(res, 200, { admin });
  }

  // Daqui para baixo, somente admin
  if (pathname.startsWith('/api/admin/') && !admin) {
    return sendJson(res, 401, { ok: false, error: 'Sessão expirada. Faça login novamente.' });
  }

  if (pathname === '/api/admin/rsvps' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, rsvps: readJson(RSVP_FILE, []) });
  }

  if (pathname === '/api/admin/rsvp/delete' && req.method === 'POST') {
    const body = await readJsonBody(req, MAX_SMALL_BYTES);
    const list = readJson(RSVP_FILE, []);
    const next = list.filter(r => r.id !== body.id);
    writeJsonAtomic(RSVP_FILE, next);
    return sendJson(res, 200, { ok: true, removed: list.length - next.length });
  }

  if (pathname === '/api/admin/upload' && req.method === 'POST') {
    const body = await readJsonBody(req, MAX_UPLOAD_BYTES);
    const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(body.data || ''));
    if (!match) return sendJson(res, 400, { ok: false, error: 'Envie uma imagem JPG, PNG, WEBP ou GIF.' });
    const buf = Buffer.from(match[1], 'base64');
    const ext = detectImage(buf);
    if (!ext) return sendJson(res, 400, { ok: false, error: 'Formato de imagem não suportado. Use JPG, PNG, WEBP ou GIF.' });
    if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    const fileName = crypto.randomBytes(12).toString('hex') + ext;
    fs.writeFileSync(path.join(UPLOAD_DIR, fileName), buf);
    return sendJson(res, 200, { ok: true, url: `/uploads/${fileName}`, bytes: buf.length });
  }

  // Baixa uma imagem externa e guarda em /uploads (mesmo link = mesmo arquivo)
  if (pathname === '/api/admin/import-image' && req.method === 'POST') {
    const body = await readJsonBody(req, MAX_SMALL_BYTES);
    const buf = await fetchRemote(body.url, 15 * 1024 * 1024, 'image/avif,image/webp,image/*,*/*;q=0.8');
    const ext = detectImage(buf);
    if (!ext) return sendJson(res, 415, { ok: false, error: 'O link não devolveu uma imagem' });
    if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    const fileName = crypto.createHash('sha256').update(String(body.url)).digest('hex').slice(0, 24) + ext;
    const filePath = path.join(UPLOAD_DIR, fileName);
    if (!fs.existsSync(filePath)) fs.writeFileSync(filePath, buf);
    return sendJson(res, 200, { ok: true, url: `/uploads/${fileName}`, bytes: buf.length });
  }

  // Lê a página do Casar.com e lista as fotos enviadas pelos noivos
  if (pathname === '/api/admin/scan-casar' && req.method === 'POST') {
    const body = await readJsonBody(req, MAX_SMALL_BYTES);
    const u = assertPublicHttps(body.url);
    if (!/(^|\.)casar\.com$/i.test(u.hostname)) {
      return sendJson(res, 400, { ok: false, error: 'Informe o link do seu site no Casar.com' });
    }
    const html = (await fetchRemote(u.href, 5 * 1024 * 1024, 'text/html,*/*;q=0.8')).toString('utf-8');
    return sendJson(res, 200, { ok: true, photos: extractCasarPhotos(html) });
  }

  return sendJson(res, 404, { ok: false, error: 'Rota não encontrada' });
}

// ---------------------------------------------------------------------------
// Arquivos estáticos
// ---------------------------------------------------------------------------
function serveFile(res, filePath, extraHeaders = {}) {
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Não encontrado');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stats.size,
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch (e) {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }

  if (pathname.startsWith('/api/')) {
    try {
      await handleApi(req, res, pathname);
    } catch (err) {
      const status = err.status || 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) sendJson(res, status, { ok: false, error: err.message || 'Erro interno' });
    }
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end();
    return;
  }

  if (PUBLIC_FILES[pathname]) {
    const isAdminPage = PUBLIC_FILES[pathname] === 'admin.html';
    const headers = isAdminPage
      ? { 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' }
      : { 'Cache-Control': 'no-cache' };
    serveFile(res, path.join(DIR, PUBLIC_FILES[pathname]), headers);
    return;
  }

  const upload = /^\/uploads\/([a-f0-9]{24}\.(?:jpg|png|webp|gif))$/.exec(pathname);
  if (upload) {
    serveFile(res, path.join(UPLOAD_DIR, upload[1]), { 'Cache-Control': 'public, max-age=31536000, immutable' });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Não encontrado');
});

server.listen(PORT, HOST, () => {
  console.log(`Site de casamento rodando em  http://localhost:${PORT}`);
  console.log(`Painel de administração em    http://localhost:${PORT}/adminconsole`);
  console.log(`Senha do admin: ${ADMIN.password}   (origem: ${ADMIN.source})`);
});
