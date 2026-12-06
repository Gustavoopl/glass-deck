#!/usr/bin/env node
// Glass Deck — transforma o celular em um "Stream Deck" para o Mac.
// Servidor local em Node.js, sem dependências.
// Copyright (c) 2026 Gustavo Pinheiro de Lima. Todos os direitos reservados. Veja LICENSE.
//
//   node server.js              inicia (porta 8787)
//   node server.js --new-pin    gera um PIN novo e derruba as sessões abertas
//   PORT=9000 node server.js    outra porta
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFile } = require('child_process');

const ROOT = __dirname;
const DATA = path.join(ROOT, 'data');
const CONFIG_FILE = path.join(DATA, 'config.json');
const SESSIONS_FILE = path.join(DATA, 'sessions.json');
const ICON_CACHE = path.join(DATA, 'icon-cache');
const CUSTOM_ICONS = path.join(DATA, 'custom-icons');
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 8787;

const SESSION_DAYS = 30;
const MAX_BODY = 1.5 * 1024 * 1024;
const MIN_BUTTONS = 1;
const MAX_BUTTONS = 12;

// Pastas de onde o editor pode escolher apps. Nada fora delas pode ser aberto.
const APP_DIRS = ['/Applications', '/System/Applications', path.join(os.homedir(), 'Applications')];
// Safari e outros apps do sistema moram num "cryptex"; /Applications/Safari.app é um atalho para cá.
const SYSTEM_CRYPTEX = '/System/Volumes/Preboot/Cryptexes/App/System/Applications';

const DEFAULT_BUTTONS = [
  { label: 'ChatGPT', appPath: '/Applications/ChatGPT.app', color: '#10a37f' },
  { label: 'Cursor', appPath: '/Applications/Cursor.app', color: '#a9b4c6' },
  { label: 'ArtCraft', appPath: '/Applications/ArtCraft Launcher.app', color: '#4a6cf7' },
  { label: 'Claude', appPath: '/Applications/Claude.app', color: '#d97757' },
  { label: 'Spotify', appPath: '/Applications/Spotify.app', color: '#1db954' },
  { label: 'WhatsApp', appPath: '/Applications/WhatsApp.app', color: '#25d366' },
  { label: 'YouTube', appPath: '/Applications/YouTube.app', color: '#ff0033' },
  { label: 'Safari', appPath: '/Applications/Safari.app', color: '#1e90ff' },
  { label: 'Ajustes do Sistema', appPath: '/System/Applications/System Settings.app', color: '#8e8e93' },
];

// ---------------------------------------------------------------- armazenamento

for (const d of [DATA, ICON_CACHE, CUSTOM_ICONS]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });

function writeJson(file, obj) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function newPin() {
  return String(crypto.randomInt(0, 1e6)).padStart(6, '0');
}
function newId() { return crypto.randomBytes(4).toString('hex'); }

let config = readJson(CONFIG_FILE, null);
if (!config || !Array.isArray(config.buttons)) {
  config = {
    pin: newPin(),
    buttons: DEFAULT_BUTTONS.map(b => ({ id: newId(), ...b, customIcon: false })),
  };
  writeJson(CONFIG_FILE, config);
}
if (process.env.PIN && /^\d{4,8}$/.test(process.env.PIN)) config.pin = process.env.PIN;

let sessions = readJson(SESSIONS_FILE, {}); // token-hash -> expiresAt
if (process.argv.includes('--new-pin')) {
  config.pin = newPin();
  sessions = {};
  writeJson(CONFIG_FILE, config);
  writeJson(SESSIONS_FILE, sessions);
  console.log('Novo PIN: ' + config.pin);
}

// ---------------------------------------------------------------- rede local apenas

function normalizeIp(ip) {
  if (!ip) return '';
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}
function isLocalIp(raw) {
  const ip = normalizeIp(raw);
  if (ip === '::1' || ip === '127.0.0.1') return true;
  const m = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  const l = ip.toLowerCase();
  return l.startsWith('fe80:') || l.startsWith('fc') || l.startsWith('fd');
}
// Proteção contra DNS rebinding: só aceita Host que seja IP, localhost ou *.local
function isAllowedHost(host) {
  if (!host) return false;
  const h = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':') || /^[a-z0-9-]+\.local$/.test(h);
}

// ---------------------------------------------------------------- PIN e sessões

const attempts = new Map(); // ip -> { fails, lockedUntil }
const hashToken = t => crypto.createHash('sha256').update(t).digest('hex');

function pinMatches(pin) {
  const h = s => crypto.createHash('sha256').update(String(s)).digest();
  return crypto.timingSafeEqual(h(pin), h(config.pin));
}
function login(ip, pin) {
  const now = Date.now();
  const st = attempts.get(ip) || { fails: 0, lockedUntil: 0 };
  if (st.lockedUntil > now) return { status: 429, body: { error: 'Muitas tentativas. Aguarde ' + Math.ceil((st.lockedUntil - now) / 1000) + 's.' } };
  if (typeof pin !== 'string' || !pinMatches(pin)) {
    st.fails += 1;
    if (st.fails >= 5) { st.lockedUntil = now + 5 * 60 * 1000; st.fails = 0; }
    attempts.set(ip, st);
    return { status: 401, body: { error: 'PIN incorreto' } };
  }
  attempts.delete(ip);
  const token = crypto.randomBytes(32).toString('base64url');
  sessions[hashToken(token)] = now + SESSION_DAYS * 864e5;
  pruneSessions();
  writeJson(SESSIONS_FILE, sessions);
  return { status: 200, body: { token } };
}
function pruneSessions() {
  const now = Date.now();
  for (const [k, exp] of Object.entries(sessions)) if (exp < now) delete sessions[k];
}
function authed(req) {
  const t = req.headers['x-token'];
  if (typeof t !== 'string' || t.length < 20) return false;
  const exp = sessions[hashToken(t)];
  return typeof exp === 'number' && exp > Date.now();
}

// ---------------------------------------------------------------- apps e ícones

function isAllowedAppPath(p) {
  if (typeof p !== 'string' || !p.startsWith('/') || !p.endsWith('.app') || p.includes('\0')) return false;
  let real;
  try { real = fs.realpathSync(p); } catch { return false; }
  if (!real.endsWith('.app')) return false;
  try { if (!fs.statSync(real).isDirectory()) return false; } catch { return false; }
  return APP_DIRS.concat(SYSTEM_CRYPTEX).some(d => real.startsWith(d + '/'));
}

function listInstalledApps() {
  const out = [];
  const seen = new Set();
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.name.endsWith('.app')) {
        if (!seen.has(full)) { seen.add(full); out.push({ name: e.name.slice(0, -4), path: full }); }
      } else if (depth > 0 && e.isDirectory()) {
        walk(full, depth - 1);
      }
    }
  };
  for (const d of APP_DIRS) walk(d, 1);
  return out.sort((a, b) => a.name.localeCompare(b.name, 'pt'));
}

// Extrai o ícone real do app usando AppKit (JXA) — funciona com .icns e Assets.car.
const ICON_JXA = `
ObjC.import('AppKit');
function run(argv){
  var img=$.NSWorkspace.sharedWorkspace.iconForFile(argv[0]);
  var s=256;
  var rep=$.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null,s,s,8,4,true,false,$.NSDeviceRGBColorSpace,0,0);
  $.NSGraphicsContext.saveGraphicsState;
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
  img.drawInRectFromRectOperationFraction($.NSMakeRect(0,0,s,s),$.NSZeroRect,$.NSCompositingOperationSourceOver,1.0);
  $.NSGraphicsContext.restoreGraphicsState;
  var png=rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG,$());
  return png.writeToFileAtomically(argv[1],true)?'ok':'fail';
}`;
const ICON_SCRIPT = path.join(DATA, 'icon.js');
fs.writeFileSync(ICON_SCRIPT, ICON_JXA);
const iconJobs = new Map();

function appIconFile(appPath) {
  try { appPath = fs.realpathSync(appPath); } catch {} // atalho (ex.: Safari) -> app real, sem a seta de alias
  let mtime = 0;
  try { mtime = fs.statSync(appPath).mtimeMs; } catch {}
  const key = crypto.createHash('sha1').update(appPath + '|' + mtime).digest('hex');
  const file = path.join(ICON_CACHE, key + '.png');
  if (fs.existsSync(file)) return Promise.resolve(file);
  if (iconJobs.has(file)) return iconJobs.get(file);
  const job = new Promise(resolve => {
    execFile('osascript', ['-l', 'JavaScript', ICON_SCRIPT, appPath, file], { timeout: 15000 }, () => {
      iconJobs.delete(file);
      resolve(fs.existsSync(file) ? file : null);
    });
  });
  iconJobs.set(file, job);
  return job;
}

function launchApp(appPath) {
  return new Promise(resolve => {
    // execFile, sem shell: o caminho nunca é interpretado como comando.
    execFile('open', ['-a', appPath], { timeout: 15000 }, (err, _o, stderr) => {
      if (err) resolve({ ok: false, error: (stderr || err.message || 'falhou').toString().trim().slice(0, 200) });
      else resolve({ ok: true });
    });
  });
}

// ---------------------------------------------------------------- ícone do app web (PNG gerado em Node puro)

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function makeTouchIcon(size) {
  const colors = DEFAULT_BUTTONS.slice(0, 6).map(b => b.color).map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const rr = (px, py, x, y, w, h, r) => { // signed distance para retângulo arredondado
    const qx = Math.abs(px - (x + w / 2)) - w / 2 + r, qy = Math.abs(py - (y + h / 2)) - h / 2 + r;
    return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - r;
  };
  const pad = size * 0.16, gap = size * 0.055;
  const cw = (size - pad * 2 - gap * 2) / 3, ch = (size - pad * 2 - gap) / 2;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const t = (x + y) / (2 * size);
      let r = 246 - 22 * t, g = 247 - 18 * t, b = 250 - 10 * t;
      for (let i = 0; i < 6; i++) {
        const cx = pad + (i % 3) * (cw + gap), cy = pad + Math.floor(i / 3) * (ch + gap);
        const d = rr(x + 0.5, y + 0.5, cx, cy, cw, ch, size * 0.045);
        const a = Math.max(0, Math.min(1, 0.5 - d));
        const glow = Math.max(0, 1 - Math.max(d, 0) / (size * 0.08)) * 0.22;
        const [cr, cg, cb] = colors[i];
        const fr = 255 * 0.35 + cr * 0.65, fg = 255 * 0.35 + cg * 0.65, fb = 255 * 0.35 + cb * 0.65;
        r = r * (1 - a) + fr * a + cr * glow * (1 - a);
        g = g * (1 - a) + fg * a + cg * glow * (1 - a);
        b = b * (1 - a) + fb * a + cb * glow * (1 - a);
      }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = Math.min(255, r); raw[o + 1] = Math.min(255, g); raw[o + 2] = Math.min(255, b); raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
const TOUCH_ICON = makeTouchIcon(180);

// ---------------------------------------------------------------- HTTP

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
};

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, 'Content-Length': data.length, ...extra });
  res.end(data);
}
const json = (res, status, obj) => send(res, status, obj, 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('too big')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

function publicButtons() {
  return config.buttons.map(b => ({
    id: b.id, label: b.label, color: b.color, appPath: b.appPath,
    appName: path.basename(b.appPath, '.app'),
    customIcon: !!b.customIcon,
    icon: '/icon/' + b.id + '?v=' + crypto.createHash('sha1').update(b.appPath + (b.iconVersion || '') + ':real').digest('hex').slice(0, 8),
  }));
}

function log(...a) { console.log(new Date().toLocaleTimeString('pt-BR'), ...a); }

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
};

const server = http.createServer(async (req, res) => {
  const ip = normalizeIp(req.socket.remoteAddress);
  if (!isLocalIp(ip)) { log('BLOQUEADO (fora da rede local):', ip); req.destroy(); return; }
  if (!isAllowedHost(req.headers.host)) return send(res, 421, 'Host não permitido', 'text/plain; charset=utf-8');

  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  try {
    // ---- arquivos públicos
    if (req.method === 'GET' && STATIC[p]) {
      const [f, type] = STATIC[p];
      return send(res, 200, fs.readFileSync(path.join(PUBLIC, f)), type, { 'Cache-Control': 'no-cache' });
    }
    if (req.method === 'GET' && (p === '/apple-touch-icon.png' || p === '/icon-180.png')) {
      return send(res, 200, TOUCH_ICON, 'image/png', { 'Cache-Control': 'max-age=86400' });
    }

    // ---- ícones (somente dos 6 botões configurados)
    if (req.method === 'GET' && p.startsWith('/icon/')) {
      const b = config.buttons.find(x => x.id === p.slice(6));
      if (!b) return send(res, 404, 'not found', 'text/plain');
      let file = null;
      if (b.customIcon) {
        const f = path.join(CUSTOM_ICONS, b.id + '.png');
        if (fs.existsSync(f)) file = f;
      }
      if (!file) file = await appIconFile(b.appPath);
      if (!file) return send(res, 404, 'sem ícone', 'text/plain');
      return send(res, 200, fs.readFileSync(file), 'image/png', { 'Cache-Control': 'max-age=31536000, immutable' });
    }

    // ---- login
    if (req.method === 'POST' && p === '/api/login') {
      const body = await readBody(req);
      const r = login(ip, body.pin);
      log(r.status === 200 ? 'Login OK:' : 'Login falhou:', ip);
      return json(res, r.status, r.body);
    }

    // ---- daqui pra baixo, só com sessão válida
    if (p.startsWith('/api/')) {
      if (!authed(req)) return json(res, 401, { error: 'Sessão expirada. Digite o PIN.' });

      if (req.method === 'GET' && p === '/api/buttons') return json(res, 200, { buttons: publicButtons() });

      if (req.method === 'POST' && p === '/api/launch') {
        const { id } = await readBody(req);
        const b = config.buttons.find(x => x.id === id);
        if (!b) return json(res, 403, { ok: false, error: 'Comando não autorizado' });
        if (!isAllowedAppPath(b.appPath)) return json(res, 404, { ok: false, error: 'App não encontrado no Mac' });
        const r = await launchApp(b.appPath);
        log(r.ok ? 'Aberto:' : 'Erro ao abrir:', b.label, r.ok ? '' : r.error, '<-', ip);
        return json(res, r.ok ? 200 : 500, r);
      }

      if (req.method === 'GET' && p === '/api/apps') return json(res, 200, { apps: listInstalledApps() });

      if (req.method === 'PUT' && p === '/api/buttons') {
        const body = await readBody(req);
        if (!Array.isArray(body.buttons) || body.buttons.length < MIN_BUTTONS || body.buttons.length > MAX_BUTTONS) return json(res, 400, { error: 'Use de 1 a 12 botões' });
        const next = [];
        for (const nb of body.buttons) {
          const old = config.buttons.find(x => x.id === nb.id);
          const id = old ? old.id : newId();
          if (!isAllowedAppPath(nb.appPath)) return json(res, 400, { error: 'App inválido: ' + String(nb.appPath).slice(0, 80) });
          const label = String(nb.label || path.basename(nb.appPath, '.app')).trim().slice(0, 24);
          const color = /^#[0-9a-f]{6}$/i.test(nb.color) ? nb.color : '#8899aa';
          const item = { id, label, appPath: nb.appPath, color, customIcon: false, iconVersion: old ? old.iconVersion : undefined };
          if (typeof nb.customIconData === 'string') {
            const m = nb.customIconData.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
            if (!m) return json(res, 400, { error: 'Ícone deve ser PNG' });
            const buf = Buffer.from(m[1], 'base64');
            if (buf.length > 600 * 1024 || buf.readUInt32BE(0) !== 0x89504e47) return json(res, 400, { error: 'Ícone inválido ou grande demais' });
            fs.writeFileSync(path.join(CUSTOM_ICONS, id + '.png'), buf, { mode: 0o600 });
            item.customIcon = true;
            item.iconVersion = newId();
          } else if (nb.customIcon && old && old.customIcon) {
            item.customIcon = true;
          } else if (old && old.customIcon) {
            item.iconVersion = newId();
            try { fs.unlinkSync(path.join(CUSTOM_ICONS, id + '.png')); } catch {}
          }
          next.push(item);
        }
        for (const old of config.buttons) {
          if (!next.some(n => n.id === old.id)) { try { fs.unlinkSync(path.join(CUSTOM_ICONS, old.id + '.png')); } catch {} }
        }
        config.buttons = next;
        writeJson(CONFIG_FILE, config);
        log('Botões atualizados pelo editor <-', ip);
        return json(res, 200, { buttons: publicButtons() });
      }

      if (req.method === 'POST' && p === '/api/logout') {
        delete sessions[hashToken(String(req.headers['x-token']))];
        writeJson(SESSIONS_FILE, sessions);
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: 'not found' });
    }

    return send(res, 404, 'Não encontrado', 'text/plain; charset=utf-8');
  } catch (e) {
    if (!res.headersSent) json(res, 400, { error: 'Requisição inválida' });
  }
});

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
  }
  return out;
}

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n  ◼◼◼  Glass Deck rodando');
  let bonjour = '';
  try { bonjour = require('child_process').execFileSync('scutil', ['--get', 'LocalHostName']).toString().trim(); } catch {}
  if (bonjour) console.log(`  ◼◼◼  Endereço fixo (use este no celular): http://${bonjour}.local:${PORT}`);
  for (const a of lanAddresses()) console.log(`  ◼◼◼  Pelo IP (muda de rede para rede): http://${a.address}:${PORT}   (${a.name})`);
  console.log(`\n  PIN: ${config.pin}\n`);
  // pré-carrega os ícones
  for (const b of config.buttons) appIconFile(b.appPath);
});
