/* ============================================================
   COMPTES JOUEURS & STATISTIQUES — base SQLite (node:sqlite, intégré à Node 22)
   Fichier : data/rafale.db (volume Docker, survit aux rebuilds).
   Le jeu reste jouable en invité : seuls les joueurs connectés ont des stats.
   ============================================================ */
const { DatabaseSync } = require('node:sqlite');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DIR, { recursive: true });
const db = new DatabaseSync(path.join(DIR, 'rafale.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    pin_hash TEXT NOT NULL,
    salt TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL
  );
  -- une ligne par partie terminée où au moins un joueur connecté a joué
  CREATE TABLE IF NOT EXISTS games (
    id INTEGER PRIMARY KEY,
    mode TEXT NOT NULL,          -- 'quiz' | 'sondage'
    teams INTEGER NOT NULL,      -- 1 si partie en équipes
    end_mode TEXT,               -- 'score' | 'questions' | 'vies' (quiz solo)
    players INTEGER NOT NULL,    -- nombre de joueurs (invités compris)
    ended_at INTEGER NOT NULL
  );
  -- une ligne par joueur CONNECTÉ et par partie
  CREATE TABLE IF NOT EXISTS game_players (
    game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    team INTEGER,
    score INTEGER NOT NULL,
    rank INTEGER NOT NULL,       -- 1 = premier (en équipes : rang de l'équipe)
    won INTEGER NOT NULL,        -- victoire comptée (3 joueurs minimum)
    best_streak INTEGER NOT NULL DEFAULT 0,
    first_finds INTEGER NOT NULL DEFAULT 0,   -- questions où il a trouvé le premier
    sd_found INTEGER NOT NULL DEFAULT 0,      -- Grand Sondage : réponses trouvées
    sd_steals INTEGER NOT NULL DEFAULT 0,     -- Grand Sondage : vols réussis
    survivor INTEGER NOT NULL DEFAULT 0,      -- mort subite : dernier survivant
    mvp INTEGER NOT NULL DEFAULT 0,           -- meilleur contributeur de son équipe
    PRIMARY KEY (game_id, user_id)
  );
  -- une ligne par question vue par un joueur connecté (quiz Rafale)
  CREATE TABLE IF NOT EXISTS answers (
    game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT NOT NULL,
    found INTEGER NOT NULL,
    time REAL,                   -- secondes, si trouvé
    first INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_gp_user ON game_players(user_id);
  CREATE INDEX IF NOT EXISTS idx_ans_user ON answers(user_id);
`);

/* ---------- Comptes ---------- */
const NAME_RE = /^[\p{L}\p{N} _'.-]{2,16}$/u;
const PIN_RE = /^\d{6}$/;

function cleanName(name) {
  return String(name || '').replace(/\s+/g, ' ').trim();
}
function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 32).toString('hex');
}

const q = {
  userByName: db.prepare('SELECT id, name, pin_hash, salt FROM users WHERE name = ?'),
  userById: db.prepare('SELECT id, name, created_at FROM users WHERE id = ?'),
  insertUser: db.prepare('INSERT INTO users (name, pin_hash, salt, created_at) VALUES (?, ?, ?, ?)'),
  insertSession: db.prepare('INSERT INTO sessions (token, user_id, created_at, last_seen) VALUES (?, ?, ?, ?)'),
  session: db.prepare('SELECT s.token, s.last_seen, u.id, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?'),
  touchSession: db.prepare('UPDATE sessions SET last_seen = ? WHERE token = ?'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
};

// Limite d'essais : 5 codes faux sur un pseudo → bloqué 10 min ; 20 par adresse IP / 10 min.
// (6 chiffres = 1 million de combinaisons : c'est cette limite qui rend l'essai en rafale inutile.)
const LOCK_MS = 10 * 60 * 1000;
const fails = new Map(); // clé → { n, until }
function lockedFor(key) {
  const f = fails.get(key);
  return f && f.until > Date.now() ? f.until - Date.now() : 0;
}
function addFail(key, max) {
  const now = Date.now();
  const f = fails.get(key);
  const cur = f && f.until > now ? f : { n: 0, until: now + LOCK_MS };
  cur.n++;
  if (cur.n >= max) cur.until = now + LOCK_MS;
  fails.set(key, cur);
}
function isLocked(key, max) {
  const f = fails.get(key);
  return !!(f && f.n >= max && f.until > Date.now());
}

function nameTaken(name) {
  return !!q.userByName.get(cleanName(name));
}

function register(name, pin) {
  name = cleanName(name);
  if (!NAME_RE.test(name)) return { error: 'Pseudo : 2 à 16 caractères (lettres, chiffres, espaces, - _ \' .).' };
  if (!PIN_RE.test(String(pin))) return { error: 'Le code doit faire exactement 6 chiffres.' };
  if (q.userByName.get(name)) return { error: 'Ce pseudo a déjà un compte. Connecte-toi, ou choisis-en un autre.' };
  const salt = crypto.randomBytes(16).toString('hex');
  const r = q.insertUser.run(name, hashPin(pin, salt), salt, Date.now());
  return { user: { id: Number(r.lastInsertRowid), name } };
}

function login(name, pin, ip) {
  name = cleanName(name);
  const key = 'n:' + name.toLowerCase(), ipKey = 'ip:' + ip;
  if (isLocked(key, 5) || isLocked(ipKey, 20)) {
    const min = Math.ceil(Math.max(lockedFor(key), lockedFor(ipKey)) / 60000);
    return { error: `Trop d'essais. Réessaie dans ${min} min.`, status: 429 };
  }
  const u = q.userByName.get(name);
  const ok = u && PIN_RE.test(String(pin)) &&
    crypto.timingSafeEqual(Buffer.from(hashPin(pin, u.salt), 'hex'), Buffer.from(u.pin_hash, 'hex'));
  if (!ok) {
    addFail(key, 5); addFail(ipKey, 20);
    return { error: 'Pseudo ou code incorrect.', status: 401 };
  }
  fails.delete(key);
  return { user: { id: u.id, name: u.name } };
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  q.insertSession.run(token, userId, now, now);
  return token;
}
function userFromToken(token) {
  if (!token || typeof token !== 'string') return null;
  const s = q.session.get(token);
  if (!s) return null;
  if (Date.now() - s.last_seen > 3600 * 1000) q.touchSession.run(Date.now(), token);
  return { id: s.id, name: s.name };
}
function logout(token) {
  if (token) q.deleteSession.run(token);
}

module.exports = { db, register, login, createSession, userFromToken, logout, nameTaken, cleanName };
