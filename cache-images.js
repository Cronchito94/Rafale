/* ============================================================
   RAFALE — Cache local des images des questions
   ------------------------------------------------------------
   Télécharge UNE FOIS toutes les images externes (https://…) des thèmes
   dans public/img/cache/ (volume Docker), et tient un index
   public/img/cache/index.json : URL d'origine → fichier local.
   Le serveur envoie alors la copie locale aux joueurs (plus rapide, et plus
   d'image cassée si le site d'origine change). Les JSON des thèmes ne sont
   PAS modifiés (pas de conflit git) et les images ne vont PAS dans git
   (dépôt public, images sous droits).

   Usage (sur le serveur) :
     docker compose exec -T rafale node cache-images.js           → télécharge ce qui manque
     docker compose exec -T rafale node cache-images.js --check   → revérifie aussi les liens d'origine
     docker compose exec -T rafale node cache-images.js --prune   → supprime les fichiers plus utilisés
   Réseau avec proxy qui inspecte le TLS (HomeSRV) : ajouter
     -e NODE_TLS_REJECT_UNAUTHORIZED=0   (comme pour fetch-images.js)
   Pas besoin de redémarrer : le serveur relit l'index tout seul.
   ============================================================ */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const QDIR = process.env.QUESTIONS_DIR || path.join(__dirname, 'questions');
const CDIR = process.env.CACHE_DIR || path.join(__dirname, 'public', 'img', 'cache');
const INDEX = path.join(CDIR, 'index.json');
const CHECK = process.argv.includes('--check');
const PRUNE = process.argv.includes('--prune');
const MAX_BYTES = 8 * 1024 * 1024;
const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg', 'image/avif': '.avif' };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function download(url) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        headers: { 'User-Agent': 'RafaleQuiz/1.0 (cache d\'images, usage privé)' },
        redirect: 'follow',
        signal: AbortSignal.timeout(45000),
      });
    } catch (e) {
      const code = e.cause?.code || e.message;
      // un problème de certificat ne se règle pas en réessayant
      if (attempt === 4 || /CERT|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(code)) throw new Error('réseau : ' + code);
      await sleep(2000 * attempt);
      continue;
    }
    if (res.status === 429 || res.status >= 500) { // trop de requêtes / serveur occupé : on patiente
      if (attempt === 4) throw new Error('HTTP ' + res.status + (res.status === 429 ? ' (trop de requêtes : relancer plus tard)' : ''));
      const wait = Number(res.headers.get('retry-after')) * 1000 || 10000 * 2 ** (attempt - 1); // 10 s, 20 s, 40 s
      await sleep(Math.min(wait, 60000));
      continue;
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!type.startsWith('image/')) throw new Error(`pas une image (${type || 'type inconnu'})`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error('fichier vide');
    if (buf.length > MAX_BYTES) throw new Error('image trop lourde (> 8 Mo)');
    return { buf, ext: EXT[type] || path.extname(new URL(url).pathname).slice(0, 6) || '.img' };
  }
}

(async () => {
  fs.mkdirSync(CDIR, { recursive: true });
  let index = {};
  try { index = JSON.parse(fs.readFileSync(INDEX, 'utf8')); } catch (e) {}

  // toutes les images externes des thèmes (visuel des questions)
  const wanted = new Map(); // url → [{ theme, q }]
  for (const f of fs.readdirSync(QDIR).filter((x) => x.endsWith('.json'))) {
    let t;
    try { t = JSON.parse(fs.readFileSync(path.join(QDIR, f), 'utf8')); } catch (e) { continue; }
    for (const q of t.questions || []) {
      const v = String(q.visual || '');
      if (!/^https?:\/\//.test(v)) continue;
      if (!wanted.has(v)) wanted.set(v, []);
      wanted.get(v).push({ theme: t.name || f, q: q.a });
    }
  }

  const todo = [...wanted.keys()].filter((u) => CHECK || !index[u] || !fs.existsSync(path.join(CDIR, index[u])));
  console.log(`🖼️  ${wanted.size} images externes dans les thèmes, ${wanted.size - todo.length} déjà en cache, ${todo.length} à télécharger.`);

  const failures = [];
  let done = 0;
  // proxy qui inspecte le TLS (certificat « auto-signé ») : inutile de continuer, tout échouerait
  const CERT_ERR = /SELF_SIGNED_CERT|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|DEPTH_ZERO_SELF_SIGNED/;
  let certIssue = false;
  const worker = async () => {
    while (todo.length) {
      const url = todo.shift();
      try {
        const { buf, ext } = await download(url);
        const name = crypto.createHash('sha1').update(url).digest('hex').slice(0, 20) + ext;
        fs.writeFileSync(path.join(CDIR, name), buf);
        index[url] = name;
        fs.writeFileSync(INDEX, JSON.stringify(index, null, 1)); // au fil de l'eau : un arrêt en cours ne perd rien
      } catch (e) {
        if (CERT_ERR.test(e.message) && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0') {
          certIssue = true;
          todo.length = 0; // on arrête tout de suite
          continue;
        }
        failures.push({ url, err: e.message, where: wanted.get(url) });
        if (CHECK && index[url]) console.log(`   ⚠️ lien d'origine mort, copie locale gardée : ${url}`);
      }
      done++;
      if (done % 25 === 0) console.log(`   … ${done} traitées`);
      await sleep(600); // on reste poli avec les sites d'origine
    }
  };
  await Promise.all([worker(), worker()]); // 2 en parallèle : Wikimedia refuse vite les rafales

  // index : uniquement les URLs encore utilisées
  for (const u of Object.keys(index)) if (!wanted.has(u)) delete index[u];
  fs.writeFileSync(INDEX, JSON.stringify(index, null, 1));

  if (PRUNE) {
    const keep = new Set([...Object.values(index), 'index.json']);
    let n = 0;
    for (const f of fs.readdirSync(CDIR)) if (!keep.has(f)) { fs.unlinkSync(path.join(CDIR, f)); n++; }
    console.log(`🧹 ${n} fichier(s) inutilisé(s) supprimé(s).`);
  }

  if (certIssue) {
    console.log('\n🔒 Arrêt : le réseau passe par un proxy qui inspecte les connexions sécurisées');
    console.log('   (certificat « SELF_SIGNED_CERT_IN_CHAIN »), Node refuse donc de télécharger.');
    console.log('   Relance en autorisant ce certificat :\n');
    console.log('   docker compose exec -T -e NODE_TLS_REJECT_UNAUTHORIZED=0 rafale node cache-images.js\n');
    process.exitCode = 1;
    return;
  }

  const cached = Object.keys(index).length;
  console.log(`✅ ${cached}/${wanted.size} images disponibles en local.`);
  if (failures.length) {
    console.log(`\n❌ ${failures.length} image(s) impossible(s) à récupérer (lien mort ou site injoignable) :`);
    for (const f of failures) {
      const w = f.where.map((x) => `${x.theme} → ${x.q}`).join(', ');
      console.log(`   - ${w}\n     ${f.url}\n     (${f.err})`);
    }
    console.log('\n   → à remplacer dans /admin (ou relancer plus tard si le site était juste indisponible).');
  }
})();
