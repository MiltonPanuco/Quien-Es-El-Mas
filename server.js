'use strict';
// Servidor de "¿Quién es el más?". Los navegadores preguntan el estado cada segundo
// (sin WebSockets), así funciona igual en WiFi local, detrás de un proxy o en un hosting.

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const QRCode = require('qrcode');

const PORT = Number(process.env.PORT) || 3000;
const BIND = process.env.BIND || '0.0.0.0';
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const MAX_PLAYERS = 100;
const ONLINE_MS = 6000;

const bank = JSON.parse(fs.readFileSync(path.join(ROOT, 'preguntas.json'), 'utf8'));
const CATEGORIES = Object.keys(bank);

const EMOJIS = [
  '🦊', '🐼', '🦁', '🐸', '🐙', '🦄', '🐯', '🐨', '🐵', '🦉', '🐺', '🦖', '🐧', '🐝', '🐶', '🐱',
  '🐰', '🐷', '🐮', '🐔', '🦈', '🐬', '🦥', '🦦', '🐢', '🐍', '🦋', '🦩', '🐻', '🐹', '🦝', '🦒',
  '🐘', '🦘', '🦔', '🐴', '🐳', '🦀', '🦜', '🦚', '🐊', '🦓', '🐞', '🐌', '😎', '🤓', '🥳', '🤠',
  '😈', '👽', '🤖', '👻', '💀', '🤡', '🧙', '🧛', '🥷', '🧜', '🦸', '🧚', '🤴', '👸', '🎃', '💩',
  '🔥', '⚡', '🌈', '⭐', '🌙', '🌵', '🌻', '🍄', '🍕', '🌮', '🍺', '🍓', '🥑', '🍩', '🌶️', '🍉',
  '⚽', '🏀', '🎸', '🎮', '🎧', '🎲', '🎯', '🏆', '👑', '💎', '🚀', '🛸', '🏍️', '🛹', '💣', '🧨',
];

// Colores claros para que el texto oscuro se lea encima.
const COLORS = [
  '#ff5d73', '#ff8a3d', '#ffc233', '#ffe45e', '#c6e84b', '#8fd14f', '#4fd66b', '#2fd39a',
  '#4ddfb5', '#22c7d6', '#6fd8ff', '#3da5ff', '#7d8cff', '#9b6bff', '#c95cf0', '#ff5cc0',
  '#ff9aa9', '#ffb98a', '#ffdc8a', '#fff3a6', '#e1f59a', '#bdeaa0', '#a5f0c4', '#a8ece6',
  '#b5e8ff', '#a9ccff', '#c3c9ff', '#d3bcff', '#ecaaff', '#ffaedd', '#d9c3a5', '#e8e8f0',
];

/* ---------- Configuración persistente ---------- */

function loadConfig() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    // primera vez: se usan los valores por defecto
  }
  return {
    key: saved.key || crypto.randomBytes(12).toString('hex'),
    mode: saved.mode === 'propias' ? 'propias' : 'clasico',
    categories: saved.categories?.filter((c) => CATEGORIES.includes(c)) ?? CATEGORIES,
    custom: saved.custom ?? [], // preguntas extra del anfitrión
    perPlayer: saved.perPlayer ?? 3,
    rounds: saved.rounds ?? 15,
    timer: saved.timer ?? 30,
    shuffle: saved.shuffle ?? true,
  };
}

const config = loadConfig();
const HOST_KEY = process.env.HOST_KEY || config.key;

function saveConfig() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

/* ---------- Estado de la partida ---------- */

const game = {
  phase: 'lobby', // lobby | writing | voting | results | final
  deck: [],
  index: 0,
  round: 0, // identificador único de cada ronda, para descartar votos atrasados
  endsAt: null,
  revealedAt: null,
  players: new Map(), // id -> { id, name, emoji, color, lastSeen }; todos son candidatos
  votes: new Map(), // id de quien vota -> id de la persona votada
  history: [], // { question, results: [{ id, name, emoji, color, votes }] }
  written: [], // { id, author, text } preguntas escritas por los jugadores
  done: new Set(), // jugadores que ya terminaron de escribir
};

const isOnline = (p) => Date.now() - p.lastSeen < ONLINE_MS;
const publicPerson = ({ id, name, emoji, color }) => ({ id, name, emoji, color });

function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function startRound() {
  game.phase = 'voting';
  game.round += 1;
  game.votes.clear();
  game.endsAt = config.timer ? Date.now() + config.timer * 1000 : null;
  game.revealedAt = null;
}

function startGame(questions, limit) {
  const deck = config.shuffle ? shuffled(questions) : [...questions];
  game.deck = limit ? deck.slice(0, limit) : deck;
  game.index = 0;
  game.history = [];
  startRound();
}

const writtenQuestions = () => game.written.map((q) => q.text);

// Se guarda una copia de cada persona, para que los premios no cambien si alguien sale.
function countVotes() {
  const counts = new Map();
  for (const target of game.votes.values()) counts.set(target, (counts.get(target) || 0) + 1);
  return [...counts]
    .map(([id, votes]) => ({ ...publicPerson(game.players.get(id)), votes }))
    .sort((a, b) => b.votes - a.votes);
}

function reveal() {
  if (game.phase !== 'voting') return;
  game.phase = 'results';
  game.endsAt = null;
  game.revealedAt = Date.now();
  game.history.push({ question: game.deck[game.index], results: countVotes() });
}

// Cierra la ronda cuando se acaba el tiempo o ya votaron todos.
function tick() {
  const everyone = (set) => game.players.size > 0 && [...game.players.keys()].every((id) => set.has(id));
  if (game.phase === 'writing') {
    if (everyone(game.done) && game.written.length) startGame(writtenQuestions(), 0);
    return;
  }
  if (game.phase !== 'voting') return;
  if ((game.endsAt && Date.now() >= game.endsAt) || everyone(game.votes)) reveal();
}
setInterval(tick, 250).unref();

/* ---------- Vistas ---------- */

function roster(myId) {
  return [...game.players.values()].map((p) => ({
    ...publicPerson(p),
    me: p.id === myId,
    online: isOnline(p),
    ready: game.phase === 'voting' ? game.votes.has(p.id) : game.phase === 'writing' && game.done.has(p.id),
  }));
}

function baseView() {
  return {
    phase: game.phase,
    round: game.round,
    number: game.index + 1,
    total: game.deck.length,
    question: game.phase === 'voting' || game.phase === 'results' ? game.deck[game.index] : null,
    mode: config.mode,
    perPlayer: config.perPlayer,
    timer: config.timer,
    writtenCount: game.written.length,
    remaining: game.endsAt ? Math.max(0, Math.ceil((game.endsAt - Date.now()) / 1000)) : null,
    sinceReveal: game.revealedAt ? Date.now() - game.revealedAt : null,
    results: game.phase === 'results' ? game.history.at(-1).results : null,
  };
}

const winnersOf = (results) => results.filter((r) => r.votes === results[0].votes);

function finalView() {
  const totals = new Map();
  const awards = game.history.map(({ question, results }) => {
    for (const r of results) {
      totals.set(r.id, { ...r, votes: (totals.get(r.id)?.votes || 0) + r.votes });
    }
    return { question, winners: winnersOf(results) };
  });
  const ranking = [...totals.values()].sort((a, b) => b.votes - a.votes);
  return { awards, legend: winnersOf(ranking) };
}

function hostView() {
  const view = baseView();
  view.players = roster(null);
  view.categories = CATEGORIES.map((name) => ({ name, count: bank[name].length }));
  view.settings = {
    mode: config.mode,
    categories: config.categories,
    custom: config.custom,
    perPlayer: config.perPlayer,
    rounds: config.rounds,
    timer: config.timer,
    shuffle: config.shuffle,
  };
  if (game.phase === 'final') view.final = finalView();
  return view;
}

function playerView(id) {
  const view = baseView();
  const me = game.players.get(id);
  if (me) me.lastSeen = Date.now();
  view.me = me ? publicPerson(me) : null;
  view.myVote = game.votes.get(id) ?? null;
  view.roster = roster(id);
  view.emojiList = EMOJIS;
  view.colorList = COLORS;
  view.mine = game.written.filter((q) => q.author === id).map(({ id: questionId, text }) => ({ id: questionId, text }));
  view.done = game.done.has(id);
  if (game.phase === 'final') view.final = finalView();
  return view;
}

/* ---------- Acciones ---------- */

class GameError extends Error {}

const cleanText = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
// "José" y "jose " cuentan como el mismo nombre.
const sameName = (name) => name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

// Emoji y color no se repiten mientras queden libres en la lista.
function checkFree(list, field, value, others, message) {
  if (!list.includes(value)) throw new GameError(message.missing);
  const used = new Set(others.map((p) => p[field]));
  if (used.has(value) && list.some((item) => !used.has(item))) throw new GameError(message.taken);
}

function join({ id, claim, name, emoji, color }) {
  // Volver a tu personaje desde otro navegador o después de borrar datos.
  if (claim) {
    const person = game.players.get(claim);
    if (!person) throw new GameError('Ese jugador ya no está');
    if (isOnline(person)) throw new GameError('Ese jugador sigue conectado');
    person.lastSeen = Date.now();
    return { id: person.id };
  }

  const existing = game.players.get(id);
  if (!existing && game.players.size >= MAX_PLAYERS) throw new GameError('La sala está llena');
  const others = [...game.players.values()].filter((p) => p !== existing);

  const clean = cleanText(name, 20);
  if (!clean) throw new GameError('Escribe tu nombre');
  if (others.some((p) => sameName(p.name) === sameName(clean))) throw new GameError('Ya hay alguien con ese nombre');
  checkFree(EMOJIS, 'emoji', emoji, others, { missing: 'Elige un emoji', taken: 'Ese emoji ya lo tiene alguien' });
  checkFree(COLORS, 'color', color, others, { missing: 'Elige un color', taken: 'Ese color ya lo tiene alguien' });

  const person = existing || { id: crypto.randomUUID() };
  Object.assign(person, { name: clean, emoji, color, lastSeen: Date.now() });
  game.players.set(person.id, person);
  return { id: person.id };
}

function vote({ id, round, choice }) {
  if (!game.players.has(id)) throw new GameError('Vuelve a entrar al juego');
  if (game.phase !== 'voting' || round !== game.round) throw new GameError('La votación ya cerró');
  if (!game.players.has(choice)) throw new GameError('Voto no válido');
  game.votes.set(id, choice);
  game.players.get(id).lastSeen = Date.now();
  tick();
  return { ok: true };
}

function assertWriting(id) {
  if (!game.players.has(id)) throw new GameError('Vuelve a entrar al juego');
  if (game.phase !== 'writing') throw new GameError('Ya no se pueden cambiar preguntas');
  game.players.get(id).lastSeen = Date.now();
}

function addQuestion({ id, text }) {
  assertWriting(id);
  const clean = cleanText(text, 160);
  if (clean.length < 8) throw new GameError('Escribe la pregunta completa');
  if (game.written.filter((q) => q.author === id).length >= config.perPlayer) {
    throw new GameError(`Máximo ${config.perPlayer} preguntas por persona`);
  }
  if (game.written.some((q) => q.text.toLowerCase() === clean.toLowerCase())) {
    throw new GameError('Alguien ya escribió esa pregunta');
  }
  game.written.push({ id: crypto.randomUUID(), author: id, text: clean });
  return { ok: true };
}

function removeQuestion({ id, questionId }) {
  assertWriting(id);
  game.written = game.written.filter((q) => q.id !== questionId || q.author !== id);
  return { ok: true };
}

function setDone({ id, done }) {
  assertWriting(id);
  if (done) game.done.add(id);
  else game.done.delete(id);
  tick();
  return { ok: true };
}

const hostActions = {
  settings({ mode, categories, custom, perPlayer, rounds, timer, shuffle }) {
    if (game.phase !== 'lobby') throw new GameError('Solo se puede cambiar en la sala de espera');
    if (mode === 'clasico' || mode === 'propias') config.mode = mode;
    if (Array.isArray(categories)) config.categories = CATEGORIES.filter((c) => categories.includes(c));
    if (Array.isArray(custom)) config.custom = custom.map((q) => cleanText(q, 160)).filter(Boolean).slice(0, 300);
    if (Number.isInteger(perPlayer) && perPlayer >= 1 && perPlayer <= 10) config.perPlayer = perPlayer;
    if (Number.isInteger(rounds) && rounds >= 0) config.rounds = rounds;
    if (Number.isInteger(timer) && timer >= 0 && timer <= 300) config.timer = timer;
    if (typeof shuffle === 'boolean') config.shuffle = shuffle;
    saveConfig();
  },
  start() {
    if (game.phase !== 'lobby') return;
    if (game.players.size < 2) throw new GameError('Se necesitan al menos 2 jugadores');
    if (config.mode === 'propias') {
      game.phase = 'writing';
      game.written = [];
      game.done.clear();
      return;
    }
    const questions = [...new Set([...config.custom, ...config.categories.flatMap((c) => bank[c])])];
    if (!questions.length) throw new GameError('Activa al menos una categoría de preguntas');
    // Las preguntas del anfitrión van primero para que no se queden fuera al recortar.
    const rest = questions.filter((q) => !config.custom.includes(q));
    const ordered = config.shuffle ? [...shuffled(config.custom), ...shuffled(rest)] : questions;
    startGame(ordered.slice(0, config.rounds || ordered.length), 0);
  },
  vote_now() {
    if (game.phase !== 'writing') return;
    if (!game.written.length) throw new GameError('Todavía no hay preguntas escritas');
    startGame(writtenQuestions(), 0);
  },
  reveal() {
    reveal();
  },
  next({ round }) {
    // "round" evita que un doble clic se salte una pregunta.
    if (game.phase !== 'results' || round !== game.round) return;
    if (game.index + 1 >= game.deck.length) {
      game.phase = 'final';
      return;
    }
    game.index += 1;
    startRound();
  },
  skip() {
    if (game.phase !== 'voting') return;
    game.deck.splice(game.index, 1);
    if (game.index < game.deck.length) startRound();
    else game.phase = game.history.length ? 'final' : 'lobby';
  },
  finish() {
    if (game.phase === 'voting') reveal();
    if (game.history.length) game.phase = 'final';
  },
  lobby() {
    game.phase = 'lobby';
    game.endsAt = null;
    game.revealedAt = null;
    game.votes.clear();
    game.history = [];
    game.written = [];
    game.done.clear();
  },
  kick({ id }) {
    game.players.delete(id);
    game.done.delete(id);
    for (const [voter, target] of game.votes) if (voter === id || target === id) game.votes.delete(voter);
    game.written = game.written.filter((q) => q.author !== id);
  },
};

/* ---------- Red ---------- */

function lanAddresses() {
  const virtual = /vethernet|virtual|vmware|vbox|wsl|hyper-v|docker|tailscale|zerotier|loopback|bluetooth/i;
  const found = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family !== 'IPv4' || net.internal || net.address.startsWith('169.254.')) continue;
      let score = virtual.test(name) ? 0 : 10;
      if (/wi-?fi|wlan|inal/i.test(name)) score += 5;
      if (net.address.startsWith('192.168.')) score += 2;
      found.push({ url: `http://${net.address}:${PORT}`, label: `${name} (${net.address})`, score });
    }
  }
  return found.sort((a, b) => b.score - a.score).map(({ url, label }) => ({ url, label }));
}

function joinAddresses() {
  const publicUrl = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
  // En internet solo sirve la dirección pública.
  if (publicUrl) return [{ url: publicUrl.replace(/\/+$/, ''), label: 'Internet' }];
  const list = lanAddresses();
  if (!list.length) list.push({ url: `http://localhost:${PORT}`, label: 'Solo esta computadora' });
  return list;
}

/* ---------- HTTP ---------- */

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};
const STATIC = {
  '/': 'player.html',
  '/host': 'host.html',
  '/style.css': 'style.css',
  '/common.js': 'common.js',
  '/player.js': 'player.js',
  '/host.js': 'host.js',
};

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 100_000) {
        reject(new GameError('Demasiados datos'));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') ?? {});
      } catch {
        reject(new GameError('Datos no válidos'));
      }
    });
    req.on('error', reject);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const route = url.pathname;
  const isHost = () => (req.headers['x-host-key'] || url.searchParams.get('k')) === HOST_KEY;

  if (req.method === 'GET') {
    if (Object.hasOwn(STATIC, route)) {
      const file = path.join(PUBLIC, STATIC[route]);
      return send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)]);
    }
    if (route === '/api/state') return send(res, 200, playerView(url.searchParams.get('id')));
    if (route.startsWith('/api/host/')) {
      if (!isHost()) return send(res, 403, { error: 'Clave de anfitrión incorrecta' });
      if (route === '/api/host/state') return send(res, 200, hostView());
      if (route === '/api/host/addresses') return send(res, 200, joinAddresses());
      if (route === '/api/host/qr') {
        const target = url.searchParams.get('url') || '';
        if (!/^https?:\/\//i.test(target) || target.length > 300) throw new GameError('Dirección no válida');
        const svg = await QRCode.toString(target, {
          type: 'svg',
          margin: 1,
          color: { dark: '#1b0b3a', light: '#ffffff' },
        });
        return send(res, 200, svg, 'image/svg+xml');
      }
    }
    return send(res, 404, { error: 'No encontrado' });
  }

  if (req.method === 'POST') {
    const body = await readJson(req);
    if (route === '/api/join') return send(res, 200, join(body));
    if (route === '/api/vote') return send(res, 200, vote(body));
    if (route === '/api/question') return send(res, 200, addQuestion(body));
    if (route === '/api/question/remove') return send(res, 200, removeQuestion(body));
    if (route === '/api/done') return send(res, 200, setDone(body));
    if (route === '/api/host/action') {
      if (!isHost()) return send(res, 403, { error: 'Clave de anfitrión incorrecta' });
      if (!Object.hasOwn(hostActions, body.action)) throw new GameError('Acción desconocida');
      hostActions[body.action](body);
      return send(res, 200, hostView());
    }
  }

  return send(res, 404, { error: 'No encontrado' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    const expected = err instanceof GameError;
    if (!expected) console.error(err);
    if (!res.headersSent) send(res, expected ? 400 : 500, { error: expected ? err.message : 'Error del servidor' });
  });
});

server.on('error', (err) => {
  console.error(
    err.code === 'EADDRINUSE'
      ? `\nEl puerto ${PORT} está ocupado. ¿Ya tienes el juego abierto en otra ventana?\n`
      : err,
  );
  process.exit(1);
});

server.listen(PORT, BIND, () => {
  saveConfig();
  const publicUrl = joinAddresses()[0].url;
  const local = process.env.PUBLIC_URL ? publicUrl : `http://localhost:${PORT}`;
  const hostUrl = `${local}/host?k=${HOST_KEY}`;
  console.log('\n  ¿QUIÉN ES EL MÁS?  está funcionando\n');
  console.log(`  Pantalla principal:\n    ${hostUrl}\n`);
  console.log(`  Tus amigos entran escaneando el QR, o en:\n    ${publicUrl}\n`);
  console.log(`  SOLO PARA TI, controlar el juego desde tu celular:\n    ${publicUrl}/?k=${HOST_KEY}\n`);
  console.log('  Para cerrar el juego: Ctrl + C\n');
  if (process.argv.includes('--abrir')) {
    const cmd = process.platform === 'win32' ? 'start ""' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    require('child_process').exec(`${cmd} "${hostUrl}"`);
  }
});
