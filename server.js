/* RIPOSTE — serveur de quiz multijoueur temps réel */
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { Server } = require('socket.io');
const accounts = require('./db'); // comptes joueurs + stats (SQLite)

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.static(path.join(__dirname, 'public')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/preview', (req, res) => res.sendFile(path.join(__dirname, 'public', 'preview.html')));

/* ---------- Chargement des sondages (mode « Grand Sondage », tout .json dans /sondages) ----------
   Format : { id, name, emoji, questions: [{ q, answers: [{ a, pts, accept? }] }] }
   pts = part estimée des « sondés » qui donnent cette réponse (sur 100). */
const SDIR = process.env.SONDAGES_DIR || path.join(__dirname, 'sondages'); // réglable pour les tests
// Un fichier = un « jeu de questions » (ex. Noël & quotidien, Aliecom). Modifiables dans /admin.
const SD_BANKS = {}; // id → { id, name, emoji, file, questions }
if (fs.existsSync(SDIR)) {
  for (const f of fs.readdirSync(SDIR).filter((f) => f.endsWith('.json'))) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(SDIR, f), 'utf8'));
      const id = data.id || f.replace(/\.json$/, '');
      const qs = (data.questions || []).filter((q) => q.q && Array.isArray(q.answers) && q.answers.length >= 3);
      SD_BANKS[id] = { ...data, id, name: data.name || id, emoji: data.emoji || '📊', file: f, questions: qs };
      console.log(`Sondages chargés : ${data.emoji || ''} ${data.name || f} (${qs.length} questions)`);
    } catch (e) {
      console.error(`⚠️ Sondage illisible : ${f} — ${e.message}`);
    }
  }
}
function saveSdBank(id) {
  const { file, ...data } = SD_BANKS[id];
  fs.writeFileSync(path.join(SDIR, file), JSON.stringify(data, null, 2) + '\n');
}
// questions jouables pour le réglage du salon : 'all' ou l'id d'un jeu de questions
// Chaque question garde l'unité de son jeu : un jeu « personnes » (vrai sondage interne,
// champ "unite": "personnes" + "sondes": nombre de répondants) affiche « 7 pers. » et non « 7 » sur 100.
function sdPool(bank) {
  const banks = bank && bank !== 'all' && SD_BANKS[bank] ? [SD_BANKS[bank]] : Object.values(SD_BANKS);
  return banks.flatMap((b) => (b.unite === 'personnes'
    ? b.questions.map((q) => ({ ...q, unite: 'personnes', sondes: Number(b.sondes) || null }))
    : b.questions));
}
// « (7) » pour un score estimé sur 100, « (7 pers.) » pour un sondage interne
const sdPtsLabel = (room, ans) => (room.sd.q.unite === 'personnes' ? `${ans.pts} pers.` : `${ans.pts}`);
function sdBankList() {
  return Object.values(SD_BANKS).map((b) => ({ id: b.id, name: b.name, emoji: b.emoji, count: b.questions.length }));
}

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
room = { code, hostId, state: lobby|countdown|question|reveal|over,
  players: Map<socketId, {pid, name, score, found, connected, purge}>,
  settings: {themes:[ids], duration, target, hints},
  deck: [], current, roundEndsAt, firstFound, timers: {hint, end, next} }
------------------------------------------ */

// Les joueurs déconnectés restent listés (away: true) avec leur score, le temps
// qu'ils reviennent : voir RECONNEXION plus bas.
function publicPlayers(room) {
  return [...room.players.entries()]
    .map(([id, p]) => ({ id, name: p.name, score: p.score, found: p.found, time: p.found ? p.lastTime : null, away: !p.connected, team: p.team ?? null,
      lives: p.lives ?? null, out: !!p.out, outRound: p.outRound ?? null, streak: p.streak || 0, account: !!p.userId }))
    .sort((a, b) => b.score - a.score);
}

/* ---------- RÈGLES SOLO (Rafale, « Chacun pour soi ») ----------
   settings.end : 'score' (premier au score cible) | 'questions' (nbQuestions puis podium)
                | 'vies' (mort subite : une vie perdue par question non trouvée)
   settings.turbo : 1 question sur 5 compte double ; settings.serie : +2 dès 3 bonnes
   réponses d'affilée. Ces règles ne s'appliquent ni en équipes ni au Grand Sondage. */
const soloRules = (room) => !teamsOn(room) && !isSondage(room);
const endMode = (room) => (soloRules(room) ? room.settings.end : 'score');

// classement final : en mort subite, les survivants d'abord, puis les éliminés les plus tardifs
/* ---------- STATISTIQUES (joueurs connectés à un compte) ----------
   Pendant la partie : compteurs dans player.st ; à la fin (podium) : saveStats → db.js.
   Partie abandonnée (retour au salon avant la fin) = rien d'enregistré. */
function st(p) {
  return p.st || (p.st = { bestStreak: 0, firstFinds: 0, sdFound: 0, sdSteals: 0, answers: [] });
}
function saveStats(room) {
  if (room.recorded) return;
  room.recorded = true;
  if (isSondage(room) && isPlateau(room)) return; // plateau : 1 appareil par équipe, joueurs non identifiés
  const entries = [...room.players.entries()];
  if (!entries.some(([, p]) => p.userId)) return; // que des invités : rien à garder
  const nPlayers = entries.length;
  const teams = teamsOn(room), sondage = isSondage(room), mode = endMode(room);
  let rankOf;
  if (teams) {
    const scores = sondage ? room.sd.scores : teamScores(room);
    rankOf = (p) => 1 + scores.filter((sc) => sc > (scores[p.team] ?? 0)).length;
  } else if (mode === 'vies') {
    const order = rankedPlayers(room).map((x) => x.id);
    rankOf = (p, id) => order.indexOf(id) + 1;
  } else {
    rankOf = (p) => 1 + entries.filter(([, o]) => o.score > p.score).length;
  }
  const rows = entries.filter(([, p]) => p.userId).map(([id, p]) => {
    const rank = rankOf(p, id);
    const mates = teams ? entries.filter(([, o]) => o.team === p.team).map(([, o]) => o) : [];
    const s = st(p);
    return {
      userId: p.userId, team: teams ? p.team : null, score: p.score, rank,
      won: rank === 1 && nPlayers >= 3,                               // victoire : 3 joueurs minimum
      bestStreak: s.bestStreak, firstFinds: s.firstFinds, sdFound: s.sdFound, sdSteals: s.sdSteals,
      survivor: !teams && mode === 'vies' && !p.out && nPlayers >= 3,
      mvp: mates.length >= 2 && p.score > 0 && mates.every((o) => o.score <= p.score),
      answers: s.answers,
    };
  });
  accounts.recordGame({ mode: sondage ? 'sondage' : 'quiz', teams, endMode: teams ? null : mode, players: nPlayers, rows });
}

function rankedPlayers(room) {
  const ps = publicPlayers(room);
  if (endMode(room) !== 'vies') return ps;
  return ps.sort((a, b) => (b.out ? b.outRound : Infinity) - (a.out ? a.outRound : Infinity) || b.score - a.score);
}

/* ---------- RECONNEXION ----------
   Un téléphone en veille ou un Wi-Fi qui coupe ne doit pas faire perdre ses points.
   Chaque navigateur envoie un identifiant permanent (pid, stocké en localStorage).
   À la déconnexion, le joueur est seulement marqué absent et gardé RECO_DELAI ms ;
   s'il revient (même pid), on lui rend sa place, son score et l'état de la partie. */
const RECO_DELAI = +process.env.RECO_DELAI_MS || 5 * 60 * 1000; // 5 min (réglable pour les tests)

function cleanPid(pid) {
  const s = String(pid || '');
  return /^[a-zA-Z0-9-]{8,64}$/.test(s) ? s : null;
}

function findByPid(room, pid) {
  if (!pid) return null;
  for (const [id, p] of room.players.entries()) if (p.pid === pid) return [id, p];
  return null;
}

// le joueur change de socket : on déplace son entrée sous le nouvel id
function rekeyPlayer(room, oldId, newId) {
  const p = room.players.get(oldId);
  room.players.delete(oldId);
  room.players.set(newId, p);
  if (room.hostId === oldId) room.hostId = newId;
  for (const g of room.guesses || []) if (g.id === oldId) g.id = newId;
  if (room.sd) {
    room.sd.face = room.sd.face.map((id) => (id === oldId ? newId : id));
    if (room.sd.turn === oldId) room.sd.turn = newId;
  }
  return p;
}

function deleteRoom(room) {
  clearTimers(room);
  for (const p of room.players.values()) clearTimeout(p.purge);
  rooms.delete(room.code);
}

/* ---------- Cache local des images (rempli par cache-images.js) ----------
   URL externe → copie dans public/img/cache/ si elle existe, sinon l'URL d'origine.
   L'index est relu tout seul quand le script l'a mis à jour (pas de redémarrage). */
const IMG_CACHE_DIR = process.env.CACHE_DIR || path.join(__dirname, 'public', 'img', 'cache');
const imgCache = { map: {}, mtime: 0, checked: 0 };
function localVisual(v) {
  if (!v || !/^https?:\/\//.test(v)) return v || null;
  const now = Date.now();
  if (now - imgCache.checked > 10000) {
    imgCache.checked = now;
    try {
      const idx = path.join(IMG_CACHE_DIR, 'index.json');
      const m = fs.statSync(idx).mtimeMs;
      if (m !== imgCache.mtime) { imgCache.map = JSON.parse(fs.readFileSync(idx, 'utf8')); imgCache.mtime = m; }
    } catch (e) { /* pas encore de cache : on garde les liens d'origine */ }
  }
  const f = imgCache.map[v];
  return f ? '/img/cache/' + f : v;
}

function roundPayload(room) {
  return {
    prompt: room.current.q,
    visual: localVisual(room.current.visual),
    zoom: room.current.zoom || null,
    theme: room.current.theme,
    themeEmoji: room.current.themeEmoji,
    duration: room.settings.duration,
    endsAt: room.roundEndsAt,
    players: publicPlayers(room),
    scoring: { n: activeCount(room), next: nextPoints(room) },
    turbo: !!room.turbo,
    qIndex: room.qIndex || 0,
    qTotal: endMode(room) === 'questions' ? room.settings.nbQuestions : null,
  };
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
  room.due = {};
  room.pause = null; // repartir de zéro (nouvelle partie, retour au salon) annule une pause
}

// Tous les minuteurs de jeu passent par ici : on retient leur échéance pour
// pouvoir les figer (pause) puis les relancer avec le temps qu'il leur restait.
function setTimer(room, key, fn, ms) {
  clearTimeout(room.timers[key]);
  room.due = room.due || {};
  room.due[key] = { fn, at: Date.now() + ms };
  room.timers[key] = setTimeout(() => {
    delete room.due[key];
    room.timers[key] = null;
    fn();
  }, ms);
}

/* ---------- PAUSE ----------
   L'hôte peut figer la partie (décompte, question ou reveal), par exemple le temps
   qu'un joueur déconnecté revienne. Les minuteurs sont suspendus, les réponses
   refusées ; à la reprise, chrono et points repartent exactement où ils étaient. */
const PAUSABLE = ['countdown', 'question', 'reveal', 'sd-buzz', 'sd-faceoff', 'sd-play', 'sd-steal', 'sd-reveal'];

function pauseRoom(room) {
  if (room.pause || !PAUSABLE.includes(room.state)) return;
  const now = Date.now();
  room.pause = {
    at: now,
    timers: Object.entries(room.due || {}).map(([key, d]) => ({ key, fn: d.fn, left: Math.max(0, d.at - now) })),
  };
  for (const k of Object.keys(room.timers)) { clearTimeout(room.timers[k]); room.timers[k] = null; }
  room.due = {};
  io.to(room.code).emit('paused', pauseInfo(room));
}

function resumeRoom(room) {
  if (!room.pause) return;
  const { at, timers } = room.pause;
  const d = Date.now() - at;
  // on décale toutes les échéances de la durée de la pause
  room.roundStart += d;
  room.roundEndsAt += d;
  if (room.countdownEndsAt) room.countdownEndsAt += d;
  room.pause = null;
  for (const t of timers) setTimer(room, t.key, t.fn, t.left);
  io.to(room.code).emit('paused', pauseInfo(room));
  if (room.sd && room.state.startsWith('sd-')) sdEmit(room);
}

// ce dont le client a besoin pour figer / relancer son affichage
function pauseInfo(room) {
  const now = room.pause ? room.pause.at : Date.now();
  return {
    paused: !!room.pause,
    state: room.state,
    endsAt: room.roundEndsAt,                       // question : nouvelle fin du chrono
    left: Math.max(0, room.roundEndsAt - now),       // question : temps restant figé
    countdown: room.state === 'countdown' ? Math.max(1, Math.round((room.countdownEndsAt - now) / 1000)) : null,
  };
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
  room.firstFinder = null;
  room.state = 'question';
  room.qIndex = (room.qIndex || 0) + 1;
  room.turbo = soloRules(room) && room.settings.turbo && room.qIndex % 5 === 0; // ⚡ 1 question sur 5
  for (const p of room.players.values()) { p.found = false; p.lastTime = null; }

  const dur = room.settings.duration * 1000;
  room.roundStart = Date.now();
  room.roundEndsAt = room.roundStart + dur;
  room.guesses = []; // réponses données pendant CE round (reset à chaque question)
  room.hint = null;

  io.to(room.code).emit('round', roundPayload(room));

  if (room.settings.hints) {
    setTimer(room, 'hint', () => {
      if (room.state !== 'question') return;
      const ans = room.current.a;
      const hint = ans[0] + ans.slice(1).replace(/[^ \-']/g, '·');
      room.hint = hint;
      io.to(room.code).emit('hint', { hint });
    }, dur * 0.55);
  }
  setTimer(room, 'end', () => endRound(room), dur);
}

function activeCount(room) {
  return [...room.players.values()].filter((p) => p.connected && !p.out).length;
}

/* Barème :
   - 3 joueurs et + : 1er = 10 pts … dernier = 1 pt (dégressif linéaire par rang)
   - 2 joueurs      : 1er = 10 pts, 2e = 1 à 5 pts selon sa rapidité
   - solo           : 1 à 10 pts selon la rapidité */
function computePoints(room, player) {
  // Mode équipe « une fois par équipe » : seul le 1er de chaque équipe marque, et le
  // barème par rang s'applique aux ÉQUIPES (1re équipe = 10 pts … dernière = 1 pt).
  if (teamRule(room) === 'equipe') {
    if (teamFound(room, player.team)) return 0; // un coéquipier a déjà marqué
    return pointsFor(room, activeTeams(room).length, foundTeams(room).length);
  }
  const n = activeCount(room);
  const rank = [...room.players.values()].filter((p) => p.found).length; // déjà trouvés avant ce joueur
  return pointsFor(room, n, rank);
}

// n = concurrents en lice (joueurs ou équipes), rank = combien ont déjà trouvé
function pointsFor(room, n, rank) {
  n = Math.max(1, n);
  const remaining = Math.max(0, room.roundEndsAt - Date.now());
  const frac = remaining / (room.settings.duration * 1000);
  if (n === 1) return Math.max(1, Math.round(10 * frac));
  if (n === 2) return rank === 0 ? 10 : Math.max(1, Math.round(5 * frac));
  return Math.max(1, Math.round(10 - (9 * rank) / (n - 1)));
}

/* ---------- ÉQUIPES ----------
   settings.teams = { on, count (2 à 4), rule: 'equipe' | 'somme' }
   - 'equipe' : une fois par équipe et par question (seul le plus rapide de l'équipe marque)
   - 'somme'  : chacun marque comme en solo, l'équipe additionne
   Chaque joueur porte player.team (index 0..count-1). Le score d'une équipe est
   toujours la somme des scores de ses membres (en 'equipe', les suivants marquent 0). */
const TEAM_MAX = 4;
const TEAM_NAMES = ['Rennes', 'Lutins', 'Flocons', 'Étoiles']; // noms par défaut, renommables dans le salon
// icônes au choix de l'hôte : uniquement dans cette palette (même liste côté client, TEAM_ICONS)
const TEAM_ICONS = [
  '🦌', '🧝', '❄️', '⭐', '🎅', '🤶', '⛄', '🎄', '🎁', '🔔', '🍪', '🕯️',
  '🐻‍❄️', '🐧', '🦊', '🐺', '🦁', '🐯', '🐼', '🐸', '🐙', '🦄', '🐉', '🦖',
  '🚀', '⚡', '🔥', '💎', '👑', '🎯', '🎸', '🍕', '🌮', '🍩', '⚽', '🏆',
];
const TEAM_ICONS_DEFAUT = ['🦌', '🧝', '❄️', '⭐'];
const teamsOn = (room) => !!(room.settings.teams && room.settings.teams.on);
const teamRule = (room) => (teamsOn(room) ? room.settings.teams.rule : null);

function activeTeams(room) {
  const set = new Set();
  for (const p of room.players.values()) if (p.connected && p.team != null) set.add(p.team);
  return [...set];
}
function teamFound(room, team) {
  return [...room.players.values()].some((p) => p.team === team && p.found);
}
function foundTeams(room) {
  return activeTeams(room).filter((t) => teamFound(room, t));
}
function teamScores(room) {
  const scores = Array.from({ length: room.settings.teams.count }, () => 0);
  for (const p of room.players.values()) if (p.team != null && p.team < scores.length) scores[p.team] += p.score;
  return scores;
}
// place les joueurs sans équipe dans l'équipe la moins nombreuse
function fillTeams(room) {
  if (!teamsOn(room)) return;
  const count = room.settings.teams.count;
  for (const p of room.players.values()) {
    if (p.team != null && p.team < count) continue;
    const sizes = Array.from({ length: count }, (_, i) => [...room.players.values()].filter((q) => q.team === i).length);
    p.team = sizes.indexOf(Math.min(...sizes));
  }
}
function shuffleTeams(room) {
  const ps = shuffle([...room.players.values()]);
  ps.forEach((p, i) => { p.team = i % room.settings.teams.count; });
}
// la question peut s'arrêter : tous les joueurs (ou toutes les équipes) présents ont trouvé
function everyoneFound(room) {
  const active = [...room.players.values()].filter((p) => p.connected && !p.out);
  if (!active.length) return false;
  if (teamRule(room) === 'equipe') return activeTeams(room).every((t) => teamFound(room, t));
  return active.every((p) => p.found);
}

/* Valeur "en jeu" pour l'affichage (null = calculée en direct côté client) */
function nextPoints(room) {
  if (teamRule(room) === 'equipe') {
    const n = Math.max(1, activeTeams(room).length), rank = foundTeams(room).length;
    if (n === 1) return null;
    if (n === 2) return rank === 0 ? 10 : null;
    if (rank >= n) return 0;
    return Math.max(1, Math.round(10 - (9 * rank) / (n - 1)));
  }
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
  for (const p of room.players.values()) {
    if (!p.userId || p.out || (!p.connected && !p.found)) continue;
    st(p).answers.push({ theme: room.current.theme, found: p.found, time: p.lastTime, first: room.firstFinder === p });
  }
  const lostLife = [];
  for (const p of room.players.values()) {
    if (p.found || p.out || !p.connected) continue;
    p.streak = 0; // série cassée
    if (endMode(room) === 'vies') {
      p.lives = Math.max(0, (p.lives ?? 0) - 1);
      lostLife.push(p.name);
      if (!p.lives) { p.out = true; p.outRound = room.qIndex; }
    }
  }
  const players = publicPlayers(room);
  room.lastReveal = {
    lostLife,
    answer: room.current.a,
    detail: room.current.detail || null,
    // image zoomée pendant la manche → on renvoie l'image pour l'afficher en entier au reveal
    fullVisual: room.current.zoom ? localVisual(room.current.visual) : null,
    players,
    guesses: room.guesses, // au reveal, tout le monde voit toutes les réponses en clair
  };
  io.to(room.code).emit('reveal', room.lastReveal);

  const alive = [...room.players.values()].filter((p) => !p.out).length;
  const winner = teamsOn(room) ? teamScores(room).some((sc) => sc >= room.settings.target)
    : endMode(room) === 'questions' ? room.qIndex >= room.settings.nbQuestions
    : endMode(room) === 'vies' ? (room.startCount > 1 ? alive <= 1 : alive === 0)
    : players.find((p) => p.score >= room.settings.target);
  setTimer(room, 'next', () => {
    if (winner) {
      room.state = 'over';
      saveStats(room);
      io.to(room.code).emit('gameOver', { players: rankedPlayers(room), endMode: endMode(room) });
    } else {
      startRound(room);
    }
  }, 4500);
}

/* ============================================================
   MODE « GRAND SONDAGE » (2 équipes)
   Une manche = une question de sondage et un tableau de réponses cachées.
   1. Face-à-face : un joueur de chaque équipe (à tour de rôle) ; le premier qui
      trouve une réponse du tableau donne la main à son équipe.
   2. La main : les membres de l'équipe répondent CHACUN SON TOUR ; une réponse
      absente du tableau (ou le temps écoulé) = une croix.
   3. 3 croix : l'autre équipe se concerte et propose UNE réponse ; si elle est au
      tableau, elle vole tous les points de la manche.
   Points de la manche = somme des réponses trouvées × multiplicateur (×2 et ×3
   sur les dernières manches). Tous les minuteurs passent par setTimer (pause OK) ;
   room.roundStart / roundEndsAt servent de chrono du tour.
   ============================================================ */
const isSondage = (room) => room.settings.game === 'sondage';
const SD_REVEAL_MS = 7000;
/* Deux installations (settings.sdSetup) :
   - 'perso'   : chacun son téléphone ; « qui parle » = un joueur connecté (id de socket)
   - 'plateau' : écran télé + 1 appareil par équipe ; « qui parle » = un nom de la liste
                 de l'équipe (settings.teams.roster), l'appareil de l'équipe tape la réponse
   Dans les deux cas : jeton de parole (id ou nom) → sdSpeakerName / sdAnswerers. */
const isPlateau = (room) => room.settings.sdSetup === 'plateau';

function sdTeamIds(room, team) {
  return [...room.players.entries()].filter(([, p]) => p.team === team && p.connected).map(([id]) => id);
}
// liste de ceux qui parlent à tour de rôle dans l'équipe
function sdSpeakers(room, team) {
  if (isPlateau(room)) {
    const roster = (room.settings.teams.roster || [])[team] || [];
    if (roster.length) return roster;
    return sdTeamIds(room, team).map((id) => sdName(room, id)); // liste vide : les appareils eux-mêmes
  }
  return sdTeamIds(room, team);
}
// prochain qui parle dans l'équipe, en tournant (tout le monde joue)
function sdNextMember(room, team) {
  const list = sdSpeakers(room, team);
  if (!list.length || !sdTeamIds(room, team).length) return null;
  const tok = list[room.sd.rot[team] % list.length];
  room.sd.rot[team]++;
  return tok;
}
function sdSpeakerName(room, tok) {
  return isPlateau(room) ? String(tok ?? '—') : sdName(room, tok);
}
// sockets autorisées à taper pour l'équipe : l'appareil d'équipe (plateau) ou le joueur qui parle (perso)
function sdAnswerers(room, team, tok) {
  if (isPlateau(room)) return sdTeamIds(room, team);
  return tok && room.players.get(tok)?.connected ? [tok] : [];
}
function sdTimer(room, ms, fn) {
  room.roundStart = Date.now();
  room.roundEndsAt = room.roundStart + ms;
  room.sd.turnMs = ms;
  setTimer(room, 'end', fn, ms);
}
function sdName(room, id) {
  const p = room.players.get(id);
  return p ? p.name : '?';
}
function sdTeamName(room, t) {
  return room.settings.teams.names[t] || TEAM_NAMES[t];
}
// cherche la réponse dans le tableau : { idx, shown } ou null
// 1er passage : correspondance exacte (évite « Mère Noël » reconnu comme « Père Noël »),
// 2e passage : tolérance aux fautes de frappe
function sdMatch(room, text) {
  const b = room.sd.board;
  const g = normalize(text);
  const exact = b.findIndex((x) => [x.a, ...(x.accept || [])].some((v) => normalize(v) === g));
  const i = exact >= 0 ? exact : b.findIndex((x) => isCorrect(text, [x.a, ...(x.accept || [])]));
  return i >= 0 ? { idx: i, shown: b[i].shown } : null;
}
function sdReveal(room, idx, player) {
  const ans = room.sd.board[idx];
  ans.shown = true;
  ans.by = player ? player.team : null;
  room.sd.bank += ans.pts;
  if (player) { player.score += ans.pts; st(player).sdFound++; } // contribution individuelle (affichée au podium)
  return ans;
}

// ce que voient les joueurs et l'écran télé (les réponses cachées ne sont jamais envoyées)
function sdPublic(room) {
  const sd = room.sd;
  const over = room.state === 'sd-reveal';
  const canAnswer = room.state === 'sd-faceoff' ? sdAnswerers(room, sd.faceTeam, sd.face[sd.faceTeam])
    : room.state === 'sd-play' ? sdAnswerers(room, sd.control, sd.turn)
    : room.state === 'sd-steal' ? sdTeamIds(room, 1 - sd.control)
    : [];
  const canBuzz = room.state === 'sd-buzz'
    ? [0, 1].filter((t) => !sd.faceTried.has(t)).flatMap((t) => sdAnswerers(room, t, sd.face[t])) : [];
  return {
    phase: room.state, plateau: isPlateau(room),
    round: sd.round, rounds: sd.rounds, mult: sd.mult,
    prompt: sd.q.q,
    unite: sd.q.unite || null, sondes: sd.q.sondes || null,
    board: sd.board.map((b, i) => (b.shown || over ? { n: i + 1, a: b.a, pts: b.pts, shown: b.shown, by: b.by } : { n: i + 1 })),
    strikes: sd.strikes, bank: sd.bank, control: sd.control, faceTeam: sd.faceTeam,
    face: sd.face, faceNames: sd.face.map((tok) => (tok == null ? null : sdSpeakerName(room, tok))),
    turn: sd.turn, turnName: sd.turn == null ? null : sdSpeakerName(room, sd.turn),
    canAnswer, canBuzz,
    scores: sd.scores, msg: sd.msg,
    endsAt: room.roundEndsAt, turnMs: sd.turnMs,
    players: publicPlayers(room),
  };
}
function sdEmit(room) {
  io.to(room.code).emit('sondage', sdPublic(room));
}

function sdStartRound(room) {
  const sd = room.sd;
  sd.round++;
  if (sd.round > sd.rounds) return sdGameOver(room);
  if (!sd.deck.length) sd.deck = shuffle(sdPool(room.settings.sdBank));
  sd.q = sd.deck.pop();
  // dernières manches : ×2 puis ×3 (à partir de 3 manches)
  sd.mult = sd.rounds >= 3 && sd.round === sd.rounds ? 3 : sd.rounds >= 3 && sd.round === sd.rounds - 1 ? 2 : 1;
  sd.board = [...sd.q.answers].sort((a, b) => b.pts - a.pts).slice(0, 8).map((a) => ({ ...a, shown: false, by: null }));
  sd.strikes = 0;
  sd.bank = 0;
  sd.control = null;
  sd.turn = null;
  sd.face = [sdNextMember(room, 0), sdNextMember(room, 1)];
  sdOpenBuzzer(room, `🔔 Face-à-face : ${sd.face.map((t) => (t == null ? '—' : sdSpeakerName(room, t))).join(' 🆚 ')} — prenez la main !`);
}

/* ---------- Face-à-face au buzzer ----------
   sd-buzz : chaque équipe peut appuyer sur « Prendre la main » ; la première répond (sd-faceoff).
   Bonne réponse → son équipe prend la main. Mauvaise → l'autre équipe répond.
   Les deux se trompent → le buzzer se rouvre. Personne n'appuie → la main alterne. */
function sdOpenBuzzer(room, msg) {
  const sd = room.sd;
  sd.faceTeam = null;
  sd.faceTried = new Set();
  room.state = 'sd-buzz';
  sd.msg = msg;
  sdTimer(room, room.settings.duration * 2000, () => sdFaceFail(room, '⏱ Personne n\'a pris la main'));
  sdEmit(room);
}

function sdBuzz(room, socket, player) {
  const sd = room.sd;
  if (room.state !== 'sd-buzz' || player.team == null || sd.faceTried.has(player.team)) return;
  if (!sdAnswerers(room, player.team, sd.face[player.team]).includes(socket.id)) return;
  sdFaceTurn(room, player.team, `🔔 Les ${sdTeamName(room, player.team)} prennent la main`);
}

function sdFaceTurn(room, team, msg) {
  const sd = room.sd;
  sd.faceTeam = team;
  room.state = 'sd-faceoff';
  sd.msg = `${msg} — à ${sdSpeakerName(room, sd.face[team])} de répondre`;
  sdTimer(room, room.settings.duration * 1000, () => sdFaceWrong(room, `⏱ Trop tard pour les ${sdTeamName(room, team)}`));
  sdEmit(room);
}

function sdFaceWrong(room, why) {
  const sd = room.sd;
  sd.faceTried.add(sd.faceTeam);
  const other = 1 - sd.faceTeam;
  if (!sd.faceTried.has(other) && sdAnswerers(room, other, sd.face[other]).length) {
    return sdFaceTurn(room, other, `${why} ❌ Aux ${sdTeamName(room, other)} de tenter leur chance`);
  }
  sdOpenBuzzer(room, `${why} ❌ Aucune des deux équipes n'a trouvé : on reprend le buzzer !`);
}

// face-à-face sans gagnant : la main alterne d'une manche à l'autre
function sdFaceFail(room, why) {
  const t = room.sd.round % 2;
  sdStartPlay(room, t, `${why} : la main passe aux ${sdTeamName(room, t)}`);
}

function sdStartPlay(room, team, msg) {
  const sd = room.sd;
  sd.control = team;
  sd.faceTeam = null;
  if (!sdTeamIds(room, team).length) return sdStartSteal(room, `${msg}… mais personne n'est là`);
  room.state = 'sd-play';
  sd.msg = msg;
  sdNextTurn(room);
}

function sdNextTurn(room, extra) {
  const sd = room.sd;
  if (sd.board.every((b) => b.shown)) return sdEndRound(room, sd.control, `🎉 Tableau complet pour les ${sdTeamName(room, sd.control)} !`);
  sd.turn = sdNextMember(room, sd.control);
  if (sd.turn == null) return sdStartSteal(room, 'Plus personne dans l\'équipe');
  if (extra) sd.msg = extra;
  sd.msg += ` — à ${sdSpeakerName(room, sd.turn)} de répondre`;
  sdTimer(room, room.settings.duration * 1000, () => sdStrike(room, `⏱ Temps écoulé pour ${sdSpeakerName(room, sd.turn)}`));
  sdEmit(room);
}

function sdStrike(room, why) {
  const sd = room.sd;
  sd.strikes++;
  if (sd.strikes >= 3) return sdStartSteal(room, `${why} : 3 croix !`);
  sd.msg = `${why} ❌`;
  sdNextTurn(room);
}

function sdStartSteal(room, why) {
  const sd = room.sd;
  const other = 1 - sd.control;
  if (!sdTeamIds(room, other).length) return sdEndRound(room, sd.control, `${why} Personne pour voler les points.`);
  room.state = 'sd-steal';
  sd.turn = null;
  sd.msg = `${why} Les ${sdTeamName(room, other)} peuvent voler les points : UNE seule réponse, concertez-vous 🔒`;
  sdTimer(room, room.settings.duration * 1000 + 10000, () => sdEndRound(room, sd.control, `⏱ Pas de réponse : les ${sdTeamName(room, sd.control)} gardent les points`));
  sdEmit(room);
}

function sdEndRound(room, winner, msg) {
  const sd = room.sd;
  clearTimers(room);
  const gain = sd.bank * sd.mult;
  sd.scores[winner] += gain;
  room.state = 'sd-reveal';
  sd.turn = null;
  sd.faceTeam = null;
  sd.msg = `${msg} → +${gain} pts pour les ${sdTeamName(room, winner)}`;
  sdEmit(room);
  setTimer(room, 'next', () => sdStartRound(room), SD_REVEAL_MS);
}

function sdGameOver(room) {
  room.state = 'over';
  saveStats(room);
  io.to(room.code).emit('gameOver', { players: publicPlayers(room), teamScores: room.sd.scores });
}

function sdAnswer(room, socket, player, text) {
  const sd = room.sd;
  const m = sdMatch(room, text);
  if (room.state === 'sd-faceoff') {
    if (player.team !== sd.faceTeam || !sdAnswerers(room, sd.faceTeam, sd.face[sd.faceTeam]).includes(socket.id)) return;
    const who = sdSpeakerName(room, sd.face[sd.faceTeam]);
    if (m && !m.shown) {
      const ans = sdReveal(room, m.idx, player);
      return sdStartPlay(room, player.team, `✅ ${who} trouve « ${ans.a} » (${sdPtsLabel(room, ans)}) : la main est aux ${sdTeamName(room, player.team)}`);
    }
    socket.emit('wrong');
    return sdFaceWrong(room, `${who} : « ${text} » n'est pas au tableau`);
  }
  if (room.state === 'sd-play') {
    if (player.team !== sd.control || !sdAnswerers(room, sd.control, sd.turn).includes(socket.id)) return;
    const who = sdSpeakerName(room, sd.turn);
    if (m && m.shown) { sd.msg = `« ${text} » est déjà au tableau, essaie autre chose — à ${who} de répondre`; return sdEmit(room); }
    clearTimers(room);
    if (m) {
      const ans = sdReveal(room, m.idx, player);
      return sdNextTurn(room, `✅ « ${ans.a} » (${sdPtsLabel(room, ans)})`);
    }
    socket.emit('wrong');
    return sdStrike(room, `${who} : « ${text} »`);
  }
  if (room.state === 'sd-steal') {
    if (player.team !== 1 - sd.control) return;
    clearTimers(room);
    if (m && !m.shown) {
      const ans = sdReveal(room, m.idx, player);
      st(player).sdSteals++;
      return sdEndRound(room, player.team, `🦹 Vol réussi ! Les ${sdTeamName(room, player.team)} trouvent « ${ans.a} »`);
    }
    socket.emit('wrong');
    return sdEndRound(room, sd.control, `❌ Vol raté (« ${text} ») : les ${sdTeamName(room, sd.control)} gardent les points`);
  }
}

// joueur (ou appareil) parti en plein sondage : on ne pénalise pas son équipe
// (appelé AVANT de le retirer, avec player.connected déjà à false)
function sdOnLeave(room, id) {
  const sd = room.sd;
  if (!sd) return;
  if (room.state === 'sd-faceoff' && !sdAnswerers(room, sd.faceTeam, sd.face[sd.faceTeam]).length) {
    clearTimers(room);
    return sdFaceWrong(room, `💤 Les ${sdTeamName(room, sd.faceTeam)} ne peuvent plus répondre`);
  }
  if (room.state === 'sd-play' && !sdAnswerers(room, sd.control, sd.turn).length) {
    clearTimers(room);
    return sdNextTurn(room, `💤 ${sdSpeakerName(room, id)} est parti`);
  }
  if (room.state === 'sd-buzz') sdEmit(room); // met à jour qui peut buzzer
}

/* ---------- Comptes : session lue dans le cookie ---------- */
const SESSION_COOKIE = 'rafale_session';
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
// joueur connecté → son pseudo de compte ; invité → pseudo libre, sauf celui d'un compte
function resolveName(socket, name) {
  if (socket.data.user) return { name: socket.data.user.name };
  const clean = String(name || 'Joueur').trim().slice(0, 16) || 'Joueur';
  if (accounts.nameTaken(clean)) return { error: `« ${clean} » est le pseudo d'un compte : connecte-toi, ou choisis un autre pseudo.` };
  return { name: clean };
}

io.use((socket, next) => {
  socket.data.user = accounts.userFromToken(parseCookies(socket.handshake.headers.cookie)[SESSION_COOKIE]);
  next();
});

/* ---------- Socket.IO ---------- */
io.on('connection', (socket) => {
  socket.data.room = null;

  socket.emit('themes', themeList());
  socket.emit('sdBanks', sdBankList());

  socket.on('createRoom', ({ name, pid }, cb) => {
    const who = resolveName(socket, name);
    if (who.error) return cb && cb({ ok: false, error: who.error });
    name = who.name;
    const code = makeCode();
    const room = {
      code,
      hostId: socket.id,
      state: 'lobby',
      players: new Map(),
      // thème Noël coché par défaut s'il existe (soirée de Noël), sinon le premier thème
      settings: { themes: THEMES.noel ? ['noel'] : Object.keys(THEMES).slice(0, 1), duration: 15, target: 100, hints: true,
        teams: { on: false, count: 2, rule: 'equipe', names: [...TEAM_NAMES], icons: [...TEAM_ICONS_DEFAUT], roster: [[], [], [], []] },
        game: 'quiz', sdRounds: 5, sdSetup: 'perso', sdBank: 'all',
        end: 'score', nbQuestions: 20, lives: 3, turbo: false, serie: false },
      deck: [],
      current: null,
      roundEndsAt: 0,
      firstFound: false,
      timers: {},
    };
    room.ownerPid = cleanPid(pid); // le créateur récupère le rôle d'hôte s'il revient
    rooms.set(code, room);
    joinPlayer(socket, room, name, pid);
    cb && cb({ ok: true, code });
  });

  socket.on('joinRoom', ({ code, name, pid }, cb) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room) return cb && cb({ ok: false, error: 'Salon introuvable. Vérifie le code.' });
    const who = resolveName(socket, name);
    if (who.error) return cb && cb({ ok: false, error: who.error });
    joinPlayer(socket, room, who.name, pid);
    cb && cb({ ok: true, code: room.code });
  });

  // retour automatique d'un joueur (page rechargée, réseau revenu) : uniquement
  // s'il était déjà dans ce salon, sinon le client repart à l'accueil
  socket.on('rejoinRoom', ({ code, pid }, cb) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    const found = room && findByPid(room, cleanPid(pid));
    if (!found || found[1].connected) return cb && cb({ ok: false });
    joinPlayer(socket, room, found[1].name, pid);
    cb && cb({ ok: true, code: room.code });
  });

  function joinPlayer(socket, room, name, rawPid) {
    const cleanName = String(name || 'Joueur').trim().slice(0, 16) || 'Joueur';
    const pid = cleanPid(rawPid);
    socket.join(room.code);
    socket.data.room = room.code;
    const prev = findByPid(room, pid);
    let player;
    if (prev && !prev[1].connected) {
      // même navigateur qui revient : il retrouve sa place et ses points
      player = rekeyPlayer(room, prev[0], socket.id);
      clearTimeout(player.purge);
      player.connected = true;
      player.name = cleanName;
      player.userId = socket.data.user ? socket.data.user.id : null;
      // le créateur du salon reprend la main ; sinon, si l'hôte n'est pas là, celui qui revient la prend
      const host = room.players.get(room.hostId);
      if (pid === room.ownerPid || !host || !host.connected) room.hostId = socket.id;
    } else {
      // nouveau joueur (ou 2e onglet du même navigateur : on ne vole pas la place)
      player = { pid: prev ? null : pid, userId: socket.data.user ? socket.data.user.id : null,
        name: cleanName, score: 0, found: false, connected: true, team: null, streak: 0,
        lives: room.state !== 'lobby' && endMode(room) === 'vies' ? room.settings.lives : null, out: false };
      room.players.set(socket.id, player);
      if (room.state !== 'lobby') fillTeams(room); // arrivée en cours de partie : on lui donne une équipe
    }
    syncLobby(room);
    sendCurrentState(socket, room, player);
  }

  // remet le joueur dans l'état actuel de la partie (arrivée ou retour en cours de jeu)
  function sendCurrentState(socket, room, player) {
    if (room.state === 'countdown') {
      socket.emit('gameStart');
      socket.emit('countdown', { seconds: pauseInfo(room).countdown || 1 });
    } else if (room.state === 'question') {
      socket.emit('round', roundPayload(room));
      if (room.hint) socket.emit('hint', { hint: room.hint });
      if (player.found) {
        socket.emit('found', { id: socket.id, name: player.name, pts: player.lastPts || 0, time: player.lastTime,
          players: publicPlayers(room), scoring: { n: activeCount(room), next: nextPoints(room) } });
      }
      broadcastGuesses(room);
    } else if (room.state === 'reveal' && room.lastReveal) {
      socket.emit('round', roundPayload(room));
      socket.emit('reveal', { ...room.lastReveal, players: publicPlayers(room) });
    } else if (room.state.startsWith('sd-') && room.sd) {
      socket.emit('sondage', sdPublic(room));
    } else if (room.state === 'over') {
      socket.emit('gameOver', { players: rankedPlayers(room), endMode: endMode(room), teamScores: room.sd ? room.sd.scores : null });
    }
    if (room.pause) socket.emit('paused', pauseInfo(room));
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
    if (['score', 'questions', 'vies'].includes(settings.end)) s.end = settings.end;
    if ([10, 20, 30].includes(+settings.nbQuestions)) s.nbQuestions = +settings.nbQuestions;
    if ([1, 3, 5].includes(+settings.lives)) s.lives = +settings.lives;
    if (typeof settings.turbo === 'boolean') s.turbo = settings.turbo;
    if (typeof settings.serie === 'boolean') s.serie = settings.serie;
    if (['quiz', 'sondage'].includes(settings.game) && settings.game !== s.game) {
      s.game = settings.game;
      if (s.game === 'sondage') {
        // le Grand Sondage se joue toujours à 2 équipes : on retient le réglage du quiz
        s.quizTeams = { on: s.teams.on, count: s.teams.count };
        s.teams.on = true; s.teams.count = 2;
        for (const p of room.players.values()) if (p.team > 1) p.team = null;
        fillTeams(room);
      } else if (s.quizTeams) {
        // retour au quiz : on remet le réglage d'avant (« Chacun pour soi » par défaut)
        s.teams.on = s.quizTeams.on; s.teams.count = s.quizTeams.count;
        s.quizTeams = null;
      }
    }
    if ([3, 5, 7].includes(+settings.sdRounds)) s.sdRounds = +settings.sdRounds;
    if (['perso', 'plateau'].includes(settings.sdSetup)) s.sdSetup = settings.sdSetup;
    if (settings.sdBank === 'all' || SD_BANKS[settings.sdBank]) s.sdBank = settings.sdBank;
    const tm = isSondage(room) ? null : settings.teams; // en sondage, équipes verrouillées (2)
    if (tm && typeof tm === 'object') {
      if (typeof tm.on === 'boolean') s.teams.on = tm.on;
      if (+tm.count >= 2 && +tm.count <= TEAM_MAX) s.teams.count = +tm.count;
      if (['equipe', 'somme'].includes(tm.rule)) s.teams.rule = tm.rule;
      // moins d'équipes : ceux d'une équipe supprimée redeviennent « sans équipe »
      for (const p of room.players.values()) if (p.team != null && p.team >= s.teams.count) p.team = null;
      if (s.teams.on && tm.on === true) fillTeams(room); // on active : tout le monde est placé
    }
    syncLobby(room);
  });

  // chaque joueur choisit son équipe dans le salon
  socket.on('chooseTeam', (team) => {
    const room = rooms.get(socket.data.room);
    const player = room && room.players.get(socket.id);
    if (!player || room.state !== 'lobby' || !teamsOn(room)) return;
    const t = parseInt(team, 10);
    if (t >= 0 && t < room.settings.teams.count) { player.team = t; syncLobby(room); }
  });

  // renommer une équipe : l'hôte, ou un membre de cette équipe (dans le salon)
  socket.on('renameTeam', ({ team, name } = {}) => {
    const room = rooms.get(socket.data.room);
    const player = room && room.players.get(socket.id);
    if (!player || room.state !== 'lobby' || !teamsOn(room)) return;
    const t = parseInt(team, 10);
    if (!(t >= 0 && t < TEAM_MAX)) return;
    if (socket.id !== room.hostId && player.team !== t) return;
    const clean = String(name || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
    room.settings.teams.names[t] = clean || TEAM_NAMES[t];
    syncLobby(room);
  });

  // icône d'une équipe : réservé à l'hôte, choisie dans la palette TEAM_ICONS
  socket.on('setTeamIcon', ({ team, icon } = {}) => {
    const room = rooms.get(socket.data.room);
    if (!room || socket.id !== room.hostId || room.state !== 'lobby' || !teamsOn(room)) return;
    const t = parseInt(team, 10);
    if (!(t >= 0 && t < TEAM_MAX) || !TEAM_ICONS.includes(icon)) return;
    const icons = room.settings.teams.icons;
    if (icons.some((ic, i) => i !== t && i < room.settings.teams.count && ic === icon)) return; // déjà prise
    icons[t] = icon;
    syncLobby(room);
  });

  // liste des joueurs d'une équipe (mode plateau) : l'hôte, ou l'appareil de cette équipe
  socket.on('setRoster', ({ team, names } = {}) => {
    const room = rooms.get(socket.data.room);
    const player = room && room.players.get(socket.id);
    if (!player || room.state !== 'lobby' || !Array.isArray(names)) return;
    const t = parseInt(team, 10);
    if (!(t >= 0 && t < TEAM_MAX)) return;
    if (socket.id !== room.hostId && player.team !== t) return;
    room.settings.teams.roster[t] = names
      .map((n) => String(n || '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16))
      .filter(Boolean).slice(0, 10);
    syncLobby(room);
  });

  // buzzer du face-à-face (Grand Sondage)
  socket.on('sdBuzz', () => {
    const room = rooms.get(socket.data.room);
    const player = room && room.players.get(socket.id);
    if (!player || !room.sd || room.pause) return;
    sdBuzz(room, socket, player);
  });

  // écran télé : suit le salon sans être un joueur (pas dans room.players)
  socket.on('watchRoom', ({ code } = {}, cb) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room) return cb && cb({ ok: false, error: 'Salon introuvable. Vérifie le code.' });
    socket.join(room.code);
    socket.data.room = room.code;
    socket.data.spectator = true;
    cb && cb({ ok: true, code: room.code });
    socket.emit('lobby', { code: room.code, hostId: room.hostId, players: publicPlayers(room), settings: room.settings, state: room.state });
    sendCurrentState(socket, room, {});
  });

  socket.on('shuffleTeams', () => {
    const room = rooms.get(socket.data.room);
    if (!room || socket.id !== room.hostId || room.state !== 'lobby' || !teamsOn(room)) return;
    shuffleTeams(room);
    syncLobby(room);
  });

  socket.on('startGame', () => {
    const room = rooms.get(socket.data.room);
    if (!room || socket.id !== room.hostId) return;
    if (room.state !== 'lobby' && room.state !== 'over') return;
    if (isSondage(room) ? !sdPool(room.settings.sdBank).length : !room.settings.themes.length) return;
    for (const p of room.players.values()) {
      p.score = 0; p.streak = 0; p.out = false; p.outRound = null;
      p.lives = endMode(room) === 'vies' ? room.settings.lives : null;
    }
    room.qIndex = 0;
    room.turbo = false;
    room.startCount = room.players.size;
    room.recorded = false;
    for (const p of room.players.values()) p.st = null;
    fillTeams(room);
    room.sd = isSondage(room) ? {
      deck: shuffle(sdPool(room.settings.sdBank)), round: 0, rounds: room.settings.sdRounds, rot: [0, 0], scores: [0, 0],
      q: null, board: [], face: [], faceTried: new Set(), faceTeam: null, turn: null, control: null, strikes: 0, bank: 0, mult: 1, msg: '', turnMs: 0,
    } : null;
    buildDeck(room);
    io.to(room.code).emit('gameStart');
    clearTimers(room);
    room.state = 'countdown';
    io.to(room.code).emit('countdown', { seconds: 10 });
    room.countdownEndsAt = Date.now() + 10000;
    setTimer(room, 'next', () => (isSondage(room) ? sdStartRound(room) : startRound(room)), 10300);
  });

  socket.on('answer', (text) => {
    const room = rooms.get(socket.data.room);
    if (room && room.sd && room.state.startsWith('sd-') && !room.pause) {
      const player = room.players.get(socket.id);
      const cleaned = String(text || '').replace(/[^\p{L}\p{N} '\-]/gu, '').trim().slice(0, 60);
      if (player && cleaned) sdAnswer(room, socket, player, cleaned);
      return;
    }
    if (!room || room.state !== 'question' || room.pause) return;
    const player = room.players.get(socket.id);
    if (!player || player.found || player.out) return; // éliminé (mort subite) : spectateur

    // Point 6 : on retire les caractères spéciaux (garde lettres/chiffres/accents,
    // espaces, tirets et apostrophes). Évite les envois parasites (Entrée seul, etc.).
    const raw = String(text || '');
    const cleaned = raw.replace(/[^\p{L}\p{N} '\-]/gu, '').trim();
    if (!cleaned) return; // rien d'exploitable → on ignore silencieusement

    // temps écoulé depuis le début de la question, à la milliseconde
    const elapsed = (Date.now() - room.roundStart) / 1000; // secondes, ex. 4.271

    if (isCorrect(cleaned, [room.current.a, ...(room.current.accept || [])])) {
      let pts = computePoints(room, player);
      if (room.turbo) pts *= 2;
      player.streak = (player.streak || 0) + 1;
      const bonus = soloRules(room) && room.settings.serie && player.streak >= 3 ? 2 : 0;
      pts += bonus;
      const wasFirst = !room.firstFound;
      room.firstFound = true;
      if (wasFirst) { room.firstFinder = player; st(player).firstFinds++; }
      st(player).bestStreak = Math.max(st(player).bestStreak, player.streak || 0);
      player.found = true;
      player.score += pts;
      player.lastTime = elapsed;
      player.lastPts = pts;
      // Point 4+5 : on enregistre la réponse (correcte) avec le temps précis
      room.guesses.push({ id: socket.id, name: player.name, text: cleaned, correct: true, time: elapsed, pts });
      io.to(room.code).emit('found', {
        id: socket.id, name: player.name, pts, first: wasFirst, time: elapsed, bonus, turbo: !!room.turbo, streak: player.streak,
        players: publicPlayers(room),
        scoring: { n: activeCount(room), next: nextPoints(room) },
      });
      // tableau des réponses du round : version filtrée par joueur (le texte d'une
      // bonne réponse EST la solution → jamais en clair pour qui n'a pas trouvé)
      broadcastGuesses(room);
      if (everyoneFound(room)) endRound(room);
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
    if ((room.state === 'question' || room.state.startsWith('sd-')) && teamsOn(room)) {
      // mode équipe : pendant une question, le chat devient un chat d'équipe
      payload.team = true;
      for (const [id, p] of room.players.entries()) {
        if (p.team === player.team) io.to(id).emit('chat', payload);
      }
    } else if (room.state === 'question') {
      // pendant une question : visible seulement par ceux qui ont déjà trouvé (+ soi-même)
      for (const [id, p] of room.players.entries()) {
        if (p.found || id === socket.id) io.to(id).emit('chat', payload);
      }
    } else {
      io.to(room.code).emit('chat', payload);
    }
  });

  socket.on('togglePause', () => {
    const room = rooms.get(socket.data.room);
    if (!room || socket.id !== room.hostId) return; // réservé à l'hôte
    room.pause ? resumeRoom(room) : pauseRoom(room);
  });

  socket.on('backToLobby', () => {
    const room = rooms.get(socket.data.room);
    if (!room || socket.id !== room.hostId) return;
    clearTimers(room);
    room.sd = null;
    room.state = 'lobby';
    for (const p of room.players.values()) { p.score = 0; p.found = false; p.out = false; p.lives = null; p.streak = 0; }
    syncLobby(room);
  });

  // départ volontaire (bouton « Quitter ») : retiré tout de suite, sans délai de reconnexion
  socket.on('leaveRoom', (cb) => {
    const room = rooms.get(socket.data.room);
    socket.data.room = null;
    if (!room) return cb && cb({ ok: true });
    socket.leave(room.code);
    const player = room.players.get(socket.id);
    if (player) {
      clearTimeout(player.purge);
      player.connected = false;
      // Grand Sondage : si c'était son tour, on passe au suivant (avant de le retirer)
      if (room.sd && room.state.startsWith('sd-') && !room.pause) sdOnLeave(room, socket.id);
      room.players.delete(socket.id);
    }
    if (!room.players.size) { deleteRoom(room); return cb && cb({ ok: true }); }
    if (socket.id === room.hostId) {
      const connected = [...room.players.entries()].filter(([, p]) => p.connected);
      room.hostId = (connected[0] || [...room.players.entries()][0])[0]; // l'hôte part : on passe la main
    }
    if (room.state === 'question' && everyoneFound(room)) endRound(room);
    syncLobby(room);
    cb && cb({ ok: true });
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.room);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (!player) return;

    // On ne supprime plus le joueur : il est marqué absent et garde son score.
    // Sans retour sous RECO_DELAI, il est retiré (et le salon s'il est vide).
    player.connected = false;
    const id = socket.id;
    if (!player.pid) {
      room.players.delete(id); // sans identifiant (2e onglet…) : impossible de le reconnaître, départ immédiat
    } else {
      player.purge = setTimeout(() => {
        const key = [...room.players.entries()].find(([, p]) => p === player)?.[0];
        if (key && !player.connected) room.players.delete(key);
        if (!room.players.size) return deleteRoom(room);
        if (rooms.get(room.code) === room) syncLobby(room);
      }, RECO_DELAI);
    }

    const connected = [...room.players.entries()].filter(([, p]) => p.connected);
    if (!room.players.size) return deleteRoom(room);
    if (connected.length && id === room.hostId) room.hostId = connected[0][0]; // transfert d'hôte
    // tous les joueurs encore là ont trouvé → on n'attend pas l'absent
    if (room.state === 'question' && everyoneFound(room)) endRound(room);
    if (room.sd && room.state.startsWith('sd-') && !room.pause) sdOnLeave(room, id);
    syncLobby(room);
  });
});

/* ============================================================
   API D'ADMINISTRATION  (éditeur de questions /admin)
   ============================================================ */
const multer = require('multer');
app.use(express.json({ limit: '2mb' }));

/* ============================================================
   COMPTES JOUEURS  (/auth/*) — pseudo + code à 6 chiffres
   Session = jeton aléatoire dans un cookie HttpOnly (1 an). Le jeu reste jouable
   en invité ; les stats ne concernent que les joueurs connectés.
   ============================================================ */
function setSession(res, token) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${365 * 24 * 3600}`);
}
app.post('/auth/register', (req, res) => {
  const { name, pin } = req.body || {};
  const r = accounts.register(name, pin);
  if (r.error) return res.status(400).json({ error: r.error });
  setSession(res, accounts.createSession(r.user.id));
  res.json({ ok: true, user: r.user });
});
app.post('/auth/login', (req, res) => {
  const { name, pin } = req.body || {};
  const r = accounts.login(name, pin, req.ip);
  if (r.error) return res.status(r.status || 400).json({ error: r.error });
  setSession(res, accounts.createSession(r.user.id));
  res.json({ ok: true, user: r.user });
});
app.post('/auth/logout', (req, res) => {
  accounts.logout(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
});
// statistiques publiques (profil d'un joueur, classement général) + page /profil
app.get('/stats/joueur/:name', (req, res) => {
  const p = accounts.getProfile(req.params.name);
  if (!p) return res.status(404).json({ error: 'Joueur introuvable.' });
  res.json(p);
});
app.get('/stats/classement', (req, res) => res.json(accounts.getLeaderboard()));
app.get('/profil', (req, res) => res.sendFile(path.join(__dirname, 'public', 'profil.html')));

app.get('/auth/me', (req, res) => {
  res.json({ user: accounts.userFromToken(parseCookies(req.headers.cookie)[SESSION_COOKIE]) });
});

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

/* ---------- Sondages (mode Grand Sondage) ----------
   Une question = { q, answers: [{ a, pts, accept? }] } : 3 à 8 réponses, pts de 1 à 100. */
function cleanSdQuestion(body) {
  const q = String((body || {}).q || '').trim().slice(0, 200);
  if (!q) return { error: 'La question est obligatoire.' };
  const answers = (Array.isArray(body.answers) ? body.answers : []).map((a) => {
    let accept = a && a.accept;
    if (typeof accept === 'string') accept = accept.split(',');
    accept = (Array.isArray(accept) ? accept : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 15);
    const pts = Math.round(Number(a && a.pts));
    return { a: String((a && a.a) || '').trim().slice(0, 40), pts, ...(accept.length ? { accept } : {}) };
  }).filter((a) => a.a);
  if (answers.length < 3 || answers.length > 8) return { error: 'Il faut entre 3 et 8 réponses.' };
  if (answers.some((a) => !(a.pts >= 1 && a.pts <= 100))) return { error: 'Chaque réponse doit valoir entre 1 et 100 points.' };
  answers.sort((x, y) => y.pts - x.pts);
  return { question: { q, answers } };
}
const sdBroadcast = () => io.emit('sdBanks', sdBankList()); // les salons voient le nouveau nombre de questions

app.get('/api/sondages', (req, res) => res.json(Object.values(SD_BANKS).map(({ file, ...b }) => b)));

app.post('/api/sondages', (req, res) => {
  const { id, name, emoji } = req.body || {};
  if (!validId(id)) return res.status(400).json({ error: 'Identifiant invalide (lettres minuscules, chiffres et tirets).' });
  if (SD_BANKS[id] || fs.existsSync(path.join(SDIR, id + '.json'))) return res.status(409).json({ error: 'Ce jeu de questions existe déjà.' });
  fs.mkdirSync(SDIR, { recursive: true });
  SD_BANKS[id] = { id, name: String(name || id).trim().slice(0, 60), emoji: String(emoji || '📊').trim().slice(0, 8), file: id + '.json', questions: [] };
  saveSdBank(id);
  sdBroadcast();
  res.json({ ok: true });
});

app.post('/api/sondages/:id/questions', (req, res) => {
  const b = SD_BANKS[req.params.id];
  if (!b) return res.status(404).json({ error: 'Jeu de questions introuvable.' });
  const r = cleanSdQuestion(req.body);
  if (r.error) return res.status(400).json({ error: r.error });
  b.questions.push(r.question);
  saveSdBank(b.id);
  sdBroadcast();
  res.json({ ok: true, count: b.questions.length });
});

app.put('/api/sondages/:id/questions/:idx', (req, res) => {
  const b = SD_BANKS[req.params.id];
  const idx = parseInt(req.params.idx, 10);
  if (!b || !(idx >= 0 && idx < b.questions.length)) return res.status(404).json({ error: 'Question introuvable.' });
  const r = cleanSdQuestion(req.body);
  if (r.error) return res.status(400).json({ error: r.error });
  b.questions[idx] = r.question;
  saveSdBank(b.id);
  res.json({ ok: true });
});

app.delete('/api/sondages/:id/questions/:idx', (req, res) => {
  const b = SD_BANKS[req.params.id];
  const idx = parseInt(req.params.idx, 10);
  if (!b || !(idx >= 0 && idx < b.questions.length)) return res.status(404).json({ error: 'Question introuvable.' });
  b.questions.splice(idx, 1);
  saveSdBank(b.id);
  sdBroadcast();
  res.json({ ok: true, count: b.questions.length });
});

// upload d'une image → renvoie le chemin /img/...
app.post('/api/upload', upload.single('image'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Fichier image manquant ou format non supporté.' });
  res.json({ ok: true, path: '/img/' + req.file.filename });
});

const PORT = process.env.PORT || 8091;
server.listen(PORT, () => console.log(`RAFALE en ligne sur le port ${PORT}`));
