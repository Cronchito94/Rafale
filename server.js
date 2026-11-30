/* RIPOSTE — serveur de quiz multijoueur temps réel */
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/preview', (req, res) => res.sendFile(path.join(__dirname, 'public', 'preview.html')));

/* ---------- Chargement des thèmes (tout .json dans /questions) ---------- */
const QDIR = path.join(__dirname, 'questions');
const IMGDIR = path.join(__dirname, 'public', 'img');
const THEMES = {};

function fileForTheme(id) {
  return path.join(QDIR, id + '.json');
}

function loadTheme(id) {
  const fp = fileForTheme(id);
  const data = JSON.parse(fs.readFileSync(fp, 'utf8'));
  if (data.id && Array.isArray(data.questions)) {
    THEMES[data.id] = data;
    return data;
  }
  throw new Error('structure invalide');
}

function saveTheme(id) {
  fs.writeFileSync(fileForTheme(id), JSON.stringify(THEMES[id], null, 2) + '\n');
}

for (const f of fs.readdirSync(QDIR).filter((f) => f.endsWith('.json'))) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(QDIR, f), 'utf8'));
    if (data.id && Array.isArray(data.questions)) {
      THEMES[data.id] = data;
      console.log(`Thème chargé : ${data.emoji || ''} ${data.name} (${data.questions.length} questions)`);
    }
  } catch (e) {
    console.error(`Fichier ignoré (JSON invalide) : ${f}`);
  }
}

/* ---------- Utilitaires ---------- */
const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function makeCode() {
  let c;
  do {
    c = Array.from({ length: 4 }, () => CODE_CHARS[(Math.random() * CODE_CHARS.length) | 0]).join('');
  } while (rooms.has(c));
  return c;
}

function normalize(s) {
  return String(s)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function levenshtein(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 99;
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
  return dp[m][n];
}

function isCorrect(guess, accepts) {
  const g = normalize(guess);
  if (!g) return false;
  for (const a of accepts) {
    const n = normalize(a);
    if (!n) continue;
    if (g === n) return true;
    const tol = n.length >= 8 ? 2 : n.length >= 5 ? 1 : 0;
    if (tol && levenshtein(g, n) <= tol) return true;
  }
  return false;
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = (Math.random() * (i + 1)) | 0;
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ---------- État d'une room ----------
room = { code, hostId, state: lobby|question|reveal|over,
  players: Map<socketId, {name, score, found, connected}>,
  settings: {themes:[ids], duration, target, hints},
  deck: [], current, roundEndsAt, firstFound, timers: {hint, end, next} }
------------------------------------------ */

function publicPlayers(room) {
  return [...room.players.entries()]
    .filter(([, p]) => p.connected)
    .map(([id, p]) => ({ id, name: p.name, score: p.score, found: p.found, time: p.found ? p.lastTime : null }))
    .sort((a, b) => b.score - a.score);
}

function themeList() {
  return Object.values(THEMES).map((t) => ({
    id: t.id, name: t.name, emoji: t.emoji || '❓', count: t.questions.length,
  }));
}

function clearTimers(room) {
  for (const k of Object.keys(room.timers)) {
    clearTimeout(room.timers[k]);
    room.timers[k] = null;
  }
}

function buildDeck(room) {
  // Tirage équilibré pondéré : on pioche à tour de rôle dans chaque thème sélectionné,
  // pour qu'un gros thème (ex. Drapeaux, 194 q) ne domine pas les autres.
  // Un thème peut porter un "weight" (défaut 1) dans son JSON : il fournit alors
  // "weight" questions par tour au lieu d'une → il apparaît plus souvent dans la partie.
  // (Ex. Grand Public weight:2 → environ 2× plus présent que les thèmes spécifiques.)
  const piles = [];
  for (const id of room.settings.themes) {
    const t = THEMES[id];
    if (t) {
      const qs = shuffle(t.questions.map((q) => ({ ...q, theme: t.name, themeEmoji: t.emoji })));
      if (qs.length) piles.push({ qs, weight: Math.max(1, parseInt(t.weight, 10) || 1) });
    }
  }
  // round-robin pondéré : "weight" questions de chaque thème par tour, jusqu'à épuisement
  const deck = [];
  let remaining = true;
  while (remaining) {
    remaining = false;
    for (const pile of piles) {
      for (let i = 0; i < pile.weight && pile.qs.length; i++) {
        deck.push(pile.qs.pop());
        remaining = true;
      }
    }
  }
  // startRound lit avec pop() (depuis la fin) → on inverse pour que l'alternance
  // des thèmes soit préservée dans l'ordre de jeu.
  room.deck = deck.reverse();
}

function startRound(room) {
  if (!room.deck.length) buildDeck(room); // toutes les questions vues → on rebat le paquet
  if (!room.deck.length) return;
  room.current = room.deck.pop();
  room.firstFound = false;
  room.state = 'question';
  for (const p of room.players.values()) { p.found = false; p.lastTime = null; }

  const dur = room.settings.duration * 1000;
  room.roundStart = Date.now();
  room.roundEndsAt = room.roundStart + dur;
  room.guesses = []; // réponses données pendant CE round (reset à chaque question)

  io.to(room.code).emit('round', {
    prompt: room.current.q,
    visual: room.current.visual || null,
    zoom: room.current.zoom || null,
    theme: room.current.theme,
    themeEmoji: room.current.themeEmoji,
    duration: room.settings.duration,
    endsAt: room.roundEndsAt,
    players: publicPlayers(room),
    scoring: { n: activeCount(room), next: nextPoints(room) },
  });

  if (room.settings.hints) {
    room.timers.hint = setTimeout(() => {
      if (room.state !== 'question') return;
      const ans = room.current.a;
      const hint = ans[0] + ans.slice(1).replace(/[^ \-']/g, '·');
      io.to(room.code).emit('hint', { hint });
    }, dur * 0.55);
  }
  room.timers.end = setTimeout(() => endRound(room), dur);
}

function activeCount(room) {
  return [...room.players.values()].filter((p) => p.connected).length;
}

/* Barème :
   - 3 joueurs et + : 1er = 10 pts … dernier = 1 pt (dégressif linéaire par rang)
   - 2 joueurs      : 1er = 10 pts, 2e = 1 à 5 pts selon sa rapidité
   - solo           : 1 à 10 pts selon la rapidité */
function computePoints(room) {
  const n = Math.max(1, activeCount(room));
  const rank = [...room.players.values()].filter((p) => p.found).length; // déjà trouvés avant ce joueur
  const remaining = Math.max(0, room.roundEndsAt - Date.now());
  const frac = remaining / (room.settings.duration * 1000);
  if (n === 1) return Math.max(1, Math.round(10 * frac));
  if (n === 2) return rank === 0 ? 10 : Math.max(1, Math.round(5 * frac));
  return Math.max(1, Math.round(10 - (9 * rank) / (n - 1)));
}

/* Valeur "en jeu" pour l'affichage (null = calculée en direct côté client) */
function nextPoints(room) {
  const n = Math.max(1, activeCount(room));
  const rank = [...room.players.values()].filter((p) => p.found).length;
  if (n === 1) return null;
  if (n === 2) return rank === 0 ? 10 : null;
  if (rank >= n) return 0;
  return Math.max(1, Math.round(10 - (9 * rank) / (n - 1)));
}

function endRound(room) {
  if (room.state !== 'question') return;
  clearTimers(room);
  room.state = 'reveal';
  const players = publicPlayers(room);
  io.to(room.code).emit('reveal', {
    answer: room.current.a,
    detail: room.current.detail || null,
    // image zoomée pendant la manche → on renvoie l'image pour l'afficher en entier au reveal
    fullVisual: room.current.zoom ? room.current.visual : null,
    players,
    guesses: room.guesses, // au reveal, tout le monde voit toutes les réponses en clair
  });

  const winner = players.find((p) => p.score >= room.settings.target);
  room.timers.next = setTimeout(() => {
    if (winner) {
      room.state = 'over';
      io.to(room.code).emit('gameOver', { players });
    } else {
      startRound(room);
    }
  }, 4500);
}

/* ---------- Socket.IO ---------- */
io.on('connection', (socket) => {
  socket.data.room = null;

  socket.emit('themes', themeList());

  socket.on('createRoom', ({ name }, cb) => {
    const code = makeCode();
    const room = {
      code,
      hostId: socket.id,
      state: 'lobby',
      players: new Map(),
      // thème Noël coché par défaut s'il existe (soirée de Noël), sinon le premier thème
      settings: { themes: THEMES.noel ? ['noel'] : Object.keys(THEMES).slice(0, 1), duration: 15, target: 100, hints: true },
      deck: [],
      current: null,
      roundEndsAt: 0,
      firstFound: false,
      timers: {},
    };
    rooms.set(code, room);
    joinPlayer(socket, room, name);
    cb && cb({ ok: true, code });
  });

  socket.on('joinRoom', ({ code, name }, cb) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room) return cb && cb({ ok: false, error: 'Salon introuvable. Vérifie le code.' });
    joinPlayer(socket, room, name);
    cb && cb({ ok: true, code: room.code });
  });

  function joinPlayer(socket, room, name) {
    const cleanName = String(name || 'Joueur').trim().slice(0, 16) || 'Joueur';
    socket.join(room.code);
    socket.data.room = room.code;
    room.players.set(socket.id, { name: cleanName, score: 0, found: false, connected: true });
    syncLobby(room);
    // si une partie est en cours, on envoie le round courant au nouvel arrivant
    if (room.state === 'question') {
      socket.emit('round', {
        prompt: room.current.q,
        visual: room.current.visual || null,
        zoom: room.current.zoom || null,
        theme: room.current.theme,
        themeEmoji: room.current.themeEmoji,
        duration: room.settings.duration,
        endsAt: room.roundEndsAt,
        players: publicPlayers(room),
        scoring: { n: activeCount(room), next: nextPoints(room) },
      });
    }
  }

  function syncLobby(room) {
    io.to(room.code).emit('lobby', {
      code: room.code,
      hostId: room.hostId,
      players: publicPlayers(room),
      settings: room.settings,
      state: room.state,
    });
  }

  socket.on('updateSettings', (settings) => {
    const room = rooms.get(socket.data.room);
    if (!room || socket.id !== room.hostId || room.state !== 'lobby') return;
    const s = room.settings;
    if (Array.isArray(settings.themes)) s.themes = settings.themes.filter((t) => THEMES[t]);
    if ([10, 15, 20, 30].includes(+settings.duration)) s.duration = +settings.duration;
    const t = parseInt(settings.target, 10);
    if (Number.isFinite(t) && t >= 10 && t <= 100000) s.target = t;
    if (typeof settings.hints === 'boolean') s.hints = settings.hints;
    syncLobby(room);
  });

  socket.on('startGame', () => {
    const room = rooms.get(socket.data.room);
    if (!room || socket.id !== room.hostId) return;
    if (room.state !== 'lobby' && room.state !== 'over') return;
    if (!room.settings.themes.length) return;
    for (const p of room.players.values()) p.score = 0;
    buildDeck(room);
    io.to(room.code).emit('gameStart');
    clearTimers(room);
    room.state = 'countdown';
    io.to(room.code).emit('countdown', { seconds: 10 });
    room.timers.next = setTimeout(() => startRound(room), 10300);
  });

  socket.on('answer', (text) => {
    const room = rooms.get(socket.data.room);
    if (!room || room.state !== 'question') return;
    const player = room.players.get(socket.id);
    if (!player || player.found) return;

    // Point 6 : on retire les caractères spéciaux (garde lettres/chiffres/accents,
    // espaces, tirets et apostrophes). Évite les envois parasites (Entrée seul, etc.).
    const raw = String(text || '');
    const cleaned = raw.replace(/[^\p{L}\p{N} '\-]/gu, '').trim();
    if (!cleaned) return; // rien d'exploitable → on ignore silencieusement

    // temps écoulé depuis le début de la question, à la milliseconde
    const elapsed = (Date.now() - room.roundStart) / 1000; // secondes, ex. 4.271

    if (isCorrect(cleaned, [room.current.a, ...(room.current.accept || [])])) {
      const pts = computePoints(room);
      const wasFirst = !room.firstFound;
      room.firstFound = true;
      player.found = true;
      player.score += pts;
      player.lastTime = elapsed;
      // Point 4+5 : on enregistre la réponse (correcte) avec le temps précis
      room.guesses.push({ id: socket.id, name: player.name, text: cleaned, correct: true, time: elapsed, pts });
      io.to(room.code).emit('found', {
        id: socket.id, name: player.name, pts, first: wasFirst, time: elapsed,
        players: publicPlayers(room),
        scoring: { n: activeCount(room), next: nextPoints(room) },
      });
      // tableau des réponses du round : version filtrée par joueur (le texte d'une
      // bonne réponse EST la solution → jamais en clair pour qui n'a pas trouvé)
      broadcastGuesses(room);
      const active = [...room.players.values()].filter((p) => p.connected);
      if (active.every((p) => p.found)) endRound(room);
    } else {
      socket.emit('wrong');
      room.guesses.push({ id: socket.id, name: player.name, text: cleaned, correct: false, time: elapsed });
      // Point 4 : le tableau des réponses (bonnes + mauvaises) est visible par tous,
      // MAIS on masque le texte des mauvaises réponses de ceux qui n'ont pas trouvé,
      // pour ne pas spoiler un variant proche. On envoie donc une version filtrée par joueur.
      broadcastGuesses(room);
    }
  });

  function broadcastGuesses(room) {
    // Panneau des joueurs : les MAUVAISES réponses sont visibles par tous en clair.
    // Le texte d'une BONNE réponse est la solution → masqué jusqu'au reveal ; seuls
    // son auteur et ceux qui ont déjà trouvé le voient. Le temps, lui, est public.
    for (const [id, p] of room.players.entries()) {
      const view = room.guesses.map((g) => {
        if (!g.correct || p.found || g.id === id) return g;
        return { id: g.id, name: g.name, text: null, correct: true, time: g.time, pts: g.pts };
      });
      io.to(id).emit('guesses', { guesses: view });
    }
  }

  socket.on('chat', (text) => {
    const room = rooms.get(socket.data.room);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (!player) return;
    const msg = String(text || '').trim().slice(0, 120);
    if (!msg) return;
    const payload = { name: player.name, text: msg };
    if (room.state === 'question') {
      // pendant une question : visible seulement par ceux qui ont déjà trouvé (+ soi-même)
      for (const [id, p] of room.players.entries()) {
        if (p.found || id === socket.id) io.to(id).emit('chat', payload);
      }
    } else {
      io.to(room.code).emit('chat', payload);
    }
  });

  socket.on('backToLobby', () => {
    const room = rooms.get(socket.data.room);
    if (!room || socket.id !== room.hostId) return;
    clearTimers(room);
    room.state = 'lobby';
    for (const p of room.players.values()) { p.score = 0; p.found = false; }
    syncLobby(room);
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.room);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (player) player.connected = false;
    room.players.delete(socket.id);

    if ([...room.players.values()].filter((p) => p.connected).length === 0) {
      clearTimers(room);
      rooms.delete(room.code);
      return;
    }
    if (socket.id === room.hostId) {
      room.hostId = [...room.players.keys()][0]; // transfert d'hôte
    }
    syncLobby(room);
  });
});

/* ============================================================
   API D'ADMINISTRATION  (éditeur de questions /admin)
   ============================================================ */
const multer = require('multer');
app.use(express.json({ limit: '2mb' }));

/* --- Authentification admin --- */
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'rafale';

app.post('/api/login', (req, res) => {
  const ok = (req.body || {}).password === ADMIN_PASSWORD;
  res.status(ok ? 200 : 401).json(ok ? { ok: true } : { error: 'Mot de passe incorrect.' });
});

app.use('/api', (req, res, next) => {
  if (req.path === '/login') return next();
  if (req.headers['x-admin-key'] === ADMIN_PASSWORD) return next();
  res.status(401).json({ error: 'Mot de passe requis.' });
});

// stockage des images uploadées dans public/img/
if (!fs.existsSync(IMGDIR)) fs.mkdirSync(IMGDIR, { recursive: true });
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, IMGDIR),
  filename: (req, file, cb) => {
    const safe = file.originalname.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '');
    const ext = path.extname(safe) || '.png';
    const base = path.basename(safe, ext).slice(0, 40) || 'image';
    cb(null, `${Date.now()}-${base}${ext}`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 6 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});

const validId = (id) => typeof id === 'string' && /^[a-z0-9-]{2,40}$/.test(id);

/* Zoom sur une partie de l'image (questions « devine le logo ») :
   { x, y } = point visé en % de l'image, scale = grossissement de départ (>1).
   Le client dézoome progressivement pendant la manche, l'image complète n'apparaît qu'au reveal. */
function cleanZoom(z) {
  if (!z || typeof z !== 'object') return null;
  const x = Number(z.x), y = Number(z.y), scale = Number(z.scale);
  if (![x, y, scale].every(Number.isFinite) || scale <= 1) return null;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  return { x: clamp(Math.round(x), 0, 100), y: clamp(Math.round(y), 0, 100), scale: clamp(Math.round(scale * 10) / 10, 1.1, 10) };
}

function cleanQuestion(body) {
  const q = {};
  q.q = String(body.q || '').trim();
  q.a = String(body.a || '').trim();
  if (!q.q || !q.a) return null;
  const visual = String(body.visual || '').trim();
  if (visual) q.visual = visual;
  const detail = String(body.detail || '').trim();
  if (detail) q.detail = detail;
  const zoom = cleanZoom(body.zoom);
  if (zoom && q.visual) q.zoom = zoom;
  let accept = body.accept;
  if (typeof accept === 'string') accept = accept.split(',').map((s) => s.trim()).filter(Boolean);
  if (Array.isArray(accept) && accept.length) q.accept = accept;
  return q;
}

// liste des thèmes avec leurs questions
app.get('/api/themes', (req, res) => {
  const list = Object.values(THEMES).map((t) => ({
    id: t.id, name: t.name, emoji: t.emoji || '❓', count: t.questions.length, questions: t.questions,
  }));
  res.json(list);
});

// créer un thème
app.post('/api/themes', (req, res) => {
  const { id, name, emoji } = req.body || {};
  if (!validId(id)) return res.status(400).json({ error: "Identifiant invalide (lettres minuscules, chiffres et tirets)." });
  if (THEMES[id]) return res.status(409).json({ error: 'Un thème avec cet identifiant existe déjà.' });
  THEMES[id] = { id, name: String(name || id).trim(), emoji: String(emoji || '❓').trim(), questions: [] };
  saveTheme(id);
  res.json({ ok: true, theme: THEMES[id] });
});

// ajouter une question
app.post('/api/themes/:id/questions', (req, res) => {
  const t = THEMES[req.params.id];
  if (!t) return res.status(404).json({ error: 'Thème introuvable.' });
  const q = cleanQuestion(req.body);
  if (!q) return res.status(400).json({ error: 'La question et la réponse sont obligatoires.' });
  t.questions.push(q);
  saveTheme(t.id);
  res.json({ ok: true, index: t.questions.length - 1, count: t.questions.length });
});

// modifier une question
app.put('/api/themes/:id/questions/:idx', (req, res) => {
  const t = THEMES[req.params.id];
  if (!t) return res.status(404).json({ error: 'Thème introuvable.' });
  const idx = parseInt(req.params.idx, 10);
  if (!(idx >= 0 && idx < t.questions.length)) return res.status(404).json({ error: 'Question introuvable.' });
  const q = cleanQuestion(req.body);
  if (!q) return res.status(400).json({ error: 'La question et la réponse sont obligatoires.' });
  t.questions[idx] = q;
  saveTheme(t.id);
  res.json({ ok: true });
});

// supprimer une question
app.delete('/api/themes/:id/questions/:idx', (req, res) => {
  const t = THEMES[req.params.id];
  if (!t) return res.status(404).json({ error: 'Thème introuvable.' });
  const idx = parseInt(req.params.idx, 10);
  if (!(idx >= 0 && idx < t.questions.length)) return res.status(404).json({ error: 'Question introuvable.' });
  t.questions.splice(idx, 1);
  saveTheme(t.id);
  res.json({ ok: true, count: t.questions.length });
});

// upload d'une image → renvoie le chemin /img/...
app.post('/api/upload', upload.single('image'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Fichier image manquant ou format non supporté.' });
  res.json({ ok: true, path: '/img/' + req.file.filename });
});

const PORT = process.env.PORT || 8091;
server.listen(PORT, () => console.log(`RAFALE en ligne sur le port ${PORT}`));
