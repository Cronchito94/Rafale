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

/* ---------- Enregistrement d'une partie terminée ----------
   g = { mode, teams, endMode, players, rows: [{ userId, team, score, rank, won, bestStreak,
         firstFinds, sdFound, sdSteals, survivor, mvp, answers: [{ theme, found, time, first }] }] }
   Uniquement les joueurs connectés (rows) ; tout ou rien (transaction). */
const ins = {
  game: db.prepare('INSERT INTO games (mode, teams, end_mode, players, ended_at) VALUES (?, ?, ?, ?, ?)'),
  gp: db.prepare(`INSERT INTO game_players (game_id, user_id, team, score, rank, won, best_streak, first_finds, sd_found, sd_steals, survivor, mvp)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  ans: db.prepare('INSERT INTO answers (game_id, user_id, theme, found, time, first) VALUES (?, ?, ?, ?, ?, ?)'),
};
function recordGame(g) {
  if (!g.rows.length) return null;
  db.exec('BEGIN');
  try {
    const gameId = Number(ins.game.run(g.mode, g.teams ? 1 : 0, g.endMode || null, g.players, Date.now()).lastInsertRowid);
    for (const r of g.rows) {
      ins.gp.run(gameId, r.userId, r.team ?? null, r.score, r.rank, r.won ? 1 : 0, r.bestStreak || 0, r.firstFinds || 0,
        r.sdFound || 0, r.sdSteals || 0, r.survivor ? 1 : 0, r.mvp ? 1 : 0);
      for (const a of r.answers || []) ins.ans.run(gameId, r.userId, a.theme, a.found ? 1 : 0, a.found ? a.time : null, a.first ? 1 : 0);
    }
    db.exec('COMMIT');
    return gameId;
  } catch (e) {
    db.exec('ROLLBACK');
    console.error('⚠️ Stats non enregistrées :', e.message);
    return null;
  }
}

/* ---------- Lecture : profil, classement, badges ---------- */
const MIN_THEME = 5; // réponses minimum sur un thème pour parler de « thème fort / faible »

const rd = {
  general: db.prepare(`
    SELECT COUNT(*) games,
           COALESCE(SUM(gp.won), 0) wins,
           COALESCE(SUM(CASE WHEN g.players >= 3 THEN 1 ELSE 0 END), 0) ranked,
           COALESCE(SUM(CASE WHEN g.players >= 3 AND gp.rank <= 3 THEN 1 ELSE 0 END), 0) podiums,
           COALESCE(SUM(gp.score), 0) points,
           COALESCE(MAX(CASE WHEN g.mode = 'quiz' AND g.teams = 0 THEN gp.score END), 0) best_score,
           COALESCE(MAX(gp.best_streak), 0) best_streak,
           COALESCE(SUM(gp.first_finds), 0) first_finds,
           COALESCE(SUM(CASE WHEN g.teams = 1 THEN gp.won ELSE 0 END), 0) team_wins,
           COALESCE(SUM(gp.mvp), 0) mvp,
           COALESCE(SUM(gp.sd_found), 0) sd_found,
           COALESCE(SUM(gp.sd_steals), 0) sd_steals,
           COALESCE(SUM(gp.survivor), 0) survivor
    FROM game_players gp JOIN games g ON g.id = gp.game_id WHERE gp.user_id = ?`),
  answers: db.prepare(`SELECT COUNT(*) seen, COALESCE(SUM(found), 0) found, MIN(time) fastest, AVG(time) avg_time
                       FROM answers WHERE user_id = ?`),
  themes: db.prepare(`SELECT theme, COUNT(*) seen, SUM(found) found FROM answers WHERE user_id = ? GROUP BY theme ORDER BY seen DESC`),
  opponents: db.prepare(`SELECT COUNT(DISTINCT b.user_id) n FROM game_players a JOIN game_players b
                         ON a.game_id = b.game_id AND b.user_id != a.user_id WHERE a.user_id = ?`),
  // bête noire : celui qui a fini devant moi le plus souvent (équipes : rang d'équipe, coéquipiers exclus)
  nemesis: db.prepare(`SELECT u.name, COUNT(*) n FROM game_players a JOIN game_players b ON a.game_id = b.game_id AND b.user_id != a.user_id
                       JOIN users u ON u.id = b.user_id WHERE a.user_id = ? AND b.rank < a.rank GROUP BY b.user_id ORDER BY n DESC, u.name LIMIT 1`),
  victim: db.prepare(`SELECT u.name, COUNT(*) n FROM game_players a JOIN game_players b ON a.game_id = b.game_id AND b.user_id != a.user_id
                      JOIN users u ON u.id = b.user_id WHERE a.user_id = ? AND b.rank > a.rank GROUP BY b.user_id ORDER BY n DESC, u.name LIMIT 1`),
  recent: db.prepare(`SELECT g.mode, g.teams, g.end_mode, g.players, g.ended_at, gp.rank, gp.score, gp.won
                      FROM game_players gp JOIN games g ON g.id = gp.game_id WHERE gp.user_id = ? ORDER BY g.ended_at DESC LIMIT 10`),
  dates: db.prepare(`SELECT g.ended_at FROM game_players gp JOIN games g ON g.id = gp.game_id WHERE gp.user_id = ?`),
  board: db.prepare(`
    SELECT u.name, COUNT(gp.game_id) games, COALESCE(SUM(gp.won), 0) wins,
           COALESCE(SUM(CASE WHEN g.players >= 3 THEN 1 ELSE 0 END), 0) ranked,
           COALESCE(SUM(gp.score), 0) points,
           (SELECT MIN(time) FROM answers a WHERE a.user_id = u.id) fastest
    FROM users u LEFT JOIN game_players gp ON gp.user_id = u.id LEFT JOIN games g ON g.id = gp.game_id
    GROUP BY u.id HAVING games > 0`),
};

// jour de Noël, heure de Paris (le conteneur tourne en UTC)
function isChristmas(ts) {
  const d = new Date(ts).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris', day: 'numeric', month: 'numeric' });
  return d === '24/12' || d === '25/12';
}

function badgesFor(st) {
  const B = (icon, name, desc, got) => ({ icon, name, desc, got: !!got });
  return [
    B('🎮', 'Habitué', '10 parties jouées', st.games >= 10),
    B('💯', 'Centurion', '100 parties jouées', st.games >= 100),
    B('🥇', 'Première victoire', 'Gagner une partie (3 joueurs ou plus)', st.wins >= 1),
    B('🏆', 'Champion', '10 victoires', st.wins >= 10),
    B('⚡', 'Éclair', 'Trouver une réponse en moins d\'une seconde', st.fastest != null && st.fastest < 1),
    B('🎯', 'Tireur d\'élite', '80 % de bonnes réponses (sur 50 questions minimum)', st.seen >= 50 && st.accuracy >= 80),
    B('🔥', 'En feu', 'Série de 10 bonnes réponses d\'affilée', st.best_streak >= 10),
    B('🥷', 'Premier partout', 'Trouver le premier 50 fois', st.first_finds >= 50),
    B('🤝', 'Esprit d\'équipe', '5 victoires en équipe', st.team_wins >= 5),
    B('⭐', 'MVP', 'Meilleur joueur de son équipe 5 fois', st.mvp >= 5),
    B('🦹', 'Voleur', '5 vols réussis au Grand Sondage', st.sd_steals >= 5),
    B('💀', 'Survivant', 'Dernier survivant 3 fois en mort subite', st.survivor >= 3),
    B('🎄', 'Esprit de Noël', 'Jouer une partie le 24 ou le 25 décembre', st.christmas),
  ];
}

function getProfile(name) {
  const u = q.userByName.get(cleanName(name));
  if (!u) return null;
  const g = rd.general.get(u.id);
  const a = rd.answers.get(u.id);
  const themes = rd.themes.all(u.id).map((t) => ({ theme: t.theme, seen: t.seen, rate: Math.round((100 * t.found) / t.seen) }));
  const rated = themes.filter((t) => t.seen >= MIN_THEME);
  const best = rated.length ? rated.reduce((x, y) => (y.rate > x.rate ? y : x)) : null;
  const worst = rated.length >= 2 ? rated.reduce((x, y) => (y.rate < x.rate ? y : x)) : null;
  const stats = {
    ...g,
    winrate: g.ranked ? Math.round((100 * g.wins) / g.ranked) : null,
    seen: a.seen,
    accuracy: a.seen ? Math.round((100 * a.found) / a.seen) : null,
    fastest: a.fastest, avg_time: a.avg_time,
    opponents: rd.opponents.get(u.id).n,
    christmas: rd.dates.all(u.id).some((r) => isChristmas(r.ended_at)),
  };
  return {
    name: u.name,
    since: q.userById.get(u.id).created_at,
    stats,
    favorite: themes[0] || null,
    best,
    worst: worst !== best ? worst : null,
    themes,
    nemesis: rd.nemesis.get(u.id) || null,
    victim: rd.victim.get(u.id) || null,
    recent: rd.recent.all(u.id),
    badges: badgesFor(stats),
  };
}

// classement : victoires, puis taux de victoire, puis points
function getLeaderboard() {
  return rd.board.all()
    .map((r) => ({ ...r, winrate: r.ranked ? Math.round((100 * r.wins) / r.ranked) : null }))
    .sort((x, y) => y.wins - x.wins || (y.winrate ?? -1) - (x.winrate ?? -1) || y.points - x.points)
    .slice(0, 100);
}

module.exports = { db, register, login, createSession, userFromToken, logout, nameTaken, cleanName, recordGame, getProfile, getLeaderboard };
