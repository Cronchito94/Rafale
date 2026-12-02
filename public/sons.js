/* ============================================================
   RAFALE — SONS (module autonome, facile à retirer)
   ------------------------------------------------------------
   • Couper pour tout le monde sans rien supprimer : SONS_ACTIFS = false ci-dessous.
   • Retirer complètement : supprimer la ligne <script src="/sons.js"> en bas de
     public/index.html, puis ce fichier. Le jeu n'en dépend pas.
   • Chaque joueur peut couper le son chez lui (bouton 🔊/🔇, mémorisé : rafale_son).

   Les sons sont synthétisés par le navigateur (Web Audio) : aucun fichier audio,
   aucun droit d'auteur. Ce fichier ne fait qu'ÉCOUTER les événements du jeu
   (socket.on en plus de ceux de index.html) : il ne modifie rien au déroulé.
   ============================================================ */
const SONS_ACTIFS = true;

(() => {
  if (!SONS_ACTIFS || typeof socket === 'undefined') return;

  const KEY = 'rafale_son';
  let muted = false;
  try { muted = localStorage.getItem(KEY) === 'off'; } catch (e) {}

  /* ---------- moteur ---------- */
  let ctx = null, master = null;
  function audio() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.35; // volume général, volontairement modéré
      master.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  // les navigateurs n'autorisent le son qu'après une action du joueur
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => window.addEventListener(ev, () => audio(), { once: true, passive: true }));

  // note simple : fréquence (Hz), début (s, relatif), durée (s), forme d'onde, volume
  function tone(freq, at = 0, dur = 0.15, type = 'sine', vol = 0.6, slideTo = null) {
    const c = audio();
    if (!c || muted) return;
    const t = c.currentTime + at;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }
  // souffle (bruit filtré) : « whoosh » du Turbo
  function whoosh(at = 0, dur = 0.5) {
    const c = audio();
    if (!c || muted) return;
    const t = c.currentTime + at;
    const buf = c.createBuffer(1, Math.floor(c.sampleRate * dur), c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    src.buffer = buf;
    f.type = 'bandpass';
    f.frequency.setValueAtTime(400, t);
    f.frequency.exponentialRampToValueAtTime(3000, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.5, t + dur * 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(master);
    src.start(t);
  }

  /* ---------- bibliothèque de sons ---------- */
  const S = {
    trouve: () => { tone(880, 0, 0.12, 'triangle'); tone(1175, 0.08, 0.12, 'triangle'); tone(1568, 0.16, 0.25, 'triangle'); },
    autreTrouve: () => tone(660, 0, 0.08, 'sine', 0.25),
    faux: () => { tone(160, 0, 0.18, 'sawtooth', 0.35); tone(120, 0.12, 0.22, 'sawtooth', 0.35); },
    tic: () => tone(1000, 0, 0.05, 'square', 0.2),
    tac: () => tone(750, 0, 0.05, 'square', 0.2),
    decompte: () => tone(520, 0, 0.12, 'sine', 0.5),
    go: () => { tone(784, 0, 0.12, 'square', 0.35); tone(1046, 0.1, 0.3, 'square', 0.35); },
    reveal: () => { tone(523, 0, 0.18); tone(659, 0.1, 0.18); tone(784, 0.2, 0.3); },
    turbo: () => { whoosh(0, 0.45); tone(440, 0.3, 0.15, 'square', 0.3, 880); tone(880, 0.45, 0.2, 'square', 0.3); },
    serie: () => [1319, 1568, 2093].forEach((f, i) => tone(f, i * 0.06, 0.12, 'sine', 0.35)),
    vieEnMoins: () => tone(330, 0, 0.35, 'triangle', 0.5, 165),
    fanfare: () => [[523, 0], [659, 0.15], [784, 0.3], [1046, 0.45], [784, 0.65], [1046, 0.8]].forEach(([f, t], i) => tone(f, t, i === 5 ? 0.6 : 0.18, 'square', 0.3)),
    // Grand Sondage
    case: () => { tone(988, 0, 0.1, 'triangle'); tone(1319, 0.07, 0.3, 'triangle'); },
    croix: () => { tone(110, 0, 0.45, 'sawtooth', 0.45); tone(116, 0, 0.45, 'sawtooth', 0.45); },
    vol: () => [660, 554, 660, 554].forEach((f, i) => tone(f, i * 0.14, 0.12, 'square', 0.3)),
    buzzer: () => { tone(587, 0, 0.35, 'square', 0.4); tone(880, 0, 0.35, 'square', 0.25); },
  };

  // journal des derniers sons demandés (tests / console : RafaleSons.journal)
  const journal = [];
  for (const k of Object.keys(S)) {
    const f = S[k];
    S[k] = (...a) => { journal.push(k); if (journal.length > 60) journal.shift(); return f(...a); };
  }

  /* ---------- tic-tac des 3 dernières secondes ---------- */
  let ticTimers = [];
  function stopTic() { ticTimers.forEach(clearTimeout); ticTimers = []; }
  function startTic(endsAt) {
    stopTic();
    [3, 2, 1].forEach((n) => {
      const ms = endsAt - n * 1000 - Date.now();
      if (ms > 0) ticTimers.push(setTimeout(() => (n % 2 ? S.tic() : S.tac()), ms));
    });
  }

  /* ---------- écoute des événements du jeu ---------- */
  let prev = null; // dernier état du Grand Sondage reçu
  let cdTimers = [];
  socket.on('countdown', ({ seconds }) => {
    cdTimers.forEach(clearTimeout); cdTimers = [];
    for (let s = Math.min(3, seconds - 1); s >= 1; s--) cdTimers.push(setTimeout(S.decompte, (seconds - s) * 1000));
    cdTimers.push(setTimeout(S.go, seconds * 1000));
  });
  socket.on('round', (r) => {
    cdTimers.forEach(clearTimeout); cdTimers = [];
    if (r.turbo) S.turbo();
    const me = (r.players || []).find((p) => p.id === socket.id);
    if (!me || !me.out) startTic(r.endsAt);
  });
  socket.on('found', (f) => {
    if (f.id === socket.id) {
      stopTic();
      S.trouve();
      if (f.bonus) setTimeout(S.serie, 350);
    } else S.autreTrouve();
  });
  // au Grand Sondage, une erreur pendant la main donne une croix : le son « croix » suffit
  socket.on('wrong', () => { if (!(prev && prev.phase === 'sd-play' && document.body.classList.contains('mode-sondage'))) S.faux(); });
  socket.on('reveal', (r) => {
    stopTic();
    const me = (r.players || []).find((p) => p.id === socket.id);
    if (me && (r.lostLife || []).includes(me.name)) return S.vieEnMoins(); // mort subite : j'ai perdu une vie
    S.reveal();
  });
  socket.on('gameOver', () => { stopTic(); setTimeout(S.fanfare, 200); });
  socket.on('paused', (info) => {
    if (info.paused) { stopTic(); cdTimers.forEach(clearTimeout); cdTimers = []; return; }
    if (info.state === 'question' && !(typeof state !== 'undefined' && state.found)) startTic(info.endsAt);
  });

  // Grand Sondage : on compare chaque état reçu au précédent (prev est déclaré plus haut)
  socket.on('sondage', (d) => {
    const shown = d.board.filter((b) => b.shown).length;
    if (prev && prev.round === d.round) {
      if (prev.phase === 'sd-buzz' && d.phase === 'sd-faceoff') S.buzzer(); // une équipe a pris la main
      if (d.strikes > prev.strikes) S.croix();
      else if (shown > prev.shown) S.case();
      if (d.phase === 'sd-steal' && prev.phase !== 'sd-steal') setTimeout(S.vol, 500);
      if (d.phase === 'sd-reveal' && prev.phase !== 'sd-reveal') setTimeout(S.reveal, 300);
    }
    prev = { round: d.round, strikes: d.strikes, shown, phase: d.phase };
    // tic-tac pour celui qui doit répondre
    if (d.canAnswer.includes(socket.id) && d.phase !== 'sd-reveal') startTic(d.endsAt); else stopTic();
  });

  /* ---------- bouton 🔊/🔇 ---------- */
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'sound-btn';
  const label = () => {
    btn.textContent = muted ? '🔇' : '🔊';
    btn.title = muted ? 'Activer le son' : 'Couper le son';
    btn.setAttribute('aria-label', btn.title);
  };
  btn.onclick = () => {
    muted = !muted;
    try { localStorage.setItem(KEY, muted ? 'off' : 'on'); } catch (e) {}
    label();
    if (!muted) S.autreTrouve(); // petit son de confirmation
    else stopTic();
  };
  label();
  const style = document.createElement('style');
  style.textContent = `
    .sound-btn { position: fixed; left: 12px; bottom: 12px; z-index: 5; width: 40px; height: 40px; padding: 0; border-radius: 50%;
      font-size: 1.1rem; background: var(--panel); color: var(--ink); border: 2px solid var(--line); }
    .sound-btn:hover { border-color: var(--gold); }
    body.in-game .sound-btn { position: static; width: 34px; height: 34px; font-size: .95rem; flex: none; }`;
  document.head.appendChild(style);
  // hors partie : coin bas-gauche ; en partie : dans l'en-tête, à côté de « Pause »
  const place = () => {
    const top = document.querySelector('#game .game-top');
    const inGame = document.body.classList.contains('in-game');
    if (inGame && top && btn.parentNode !== top) top.insertBefore(btn, top.querySelector('.mini-code'));
    else if (!inGame && btn.parentNode !== document.body) document.body.appendChild(btn);
  };
  place();
  new MutationObserver(place).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // accès pour les tests et la console : RafaleSons.jouer('trouve')
  window.RafaleSons = { jouer: (n) => S[n] && S[n](), liste: Object.keys(S), coupe: () => muted, journal };
})();
