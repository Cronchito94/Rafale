/* ============================================================
   RAFALE — Import d'images depuis fr.wikipedia.org (Wikimedia)
   ------------------------------------------------------------
   Pour les thèmes NON couverts par fetch-images.js (Fandom) :
   monuments/lieux et logos de marques.

   Usage (dans Docker, réseau avec proxy TLS) :
     docker cp fetch-wikimedia.js rafale:/app/fetch-wikimedia.js
     docker compose exec -T -e NODE_TLS_REJECT_UNAUTHORIZED=0 rafale node fetch-wikimedia.js --dry-run
     docker compose exec -T -e NODE_TLS_REJECT_UNAUTHORIZED=0 rafale node fetch-wikimedia.js
     docker compose restart rafale

   Interroge l'API MediaWiki (action=query&prop=pageimages) de
   fr.wikipedia.org pour récupérer l'image principale de chaque page,
   puis ajoute les questions dans questions/*.json. Idempotent.
   Pour les LOGOS, on ne garde que les images dont le nom de fichier
   contient « logo » (évite de récupérer une photo de produit).
   ============================================================ */
const fs = require('fs');
const path = require('path');
const https = require('https');

const QDIR = path.join(__dirname, 'questions');
const DRY = process.argv.includes('--dry-run');
const THUMB = 600;
const WIKI = 'fr.wikipedia.org';
// Wikimedia throttle moins un client au User-Agent descriptif qu'un UA navigateur.
const UA = 'RafaleQuizBot/1.0 (self-hosted party quiz; image import)';

/* ---------- MANIFESTE ----------
   { theme, title (page fr.wikipedia), q, a, accept?, requireLogo? } */
const M = [];

/* ===== LIEUX & MONUMENTS — "Quel est ce monument / lieu ?" ===== */
[
  ['Tour Eiffel', 'Tour Eiffel', ['la Tour Eiffel']],
  ['Statue de la Liberté', 'Statue de la Liberté', ['la Statue de la Liberté']],
  ['Colisée', 'Colisée', ['le Colisée']],
  ['Tour de Pise', 'Tour de Pise', ['la Tour de Pise', 'Tour penchée de Pise']],
  ['Taj Mahal', 'Taj Mahal', ['le Taj Mahal']],
  ['Big Ben', 'Big Ben'],
  ['Sagrada Família', 'Sagrada Familia', ['la Sagrada Familia']],
  ['Christ Rédempteur (Rio de Janeiro)', 'Christ Rédempteur', ['le Christ Rédempteur', 'Christ du Corcovado']],
  ['Mont Rushmore', 'Mont Rushmore', ['le Mont Rushmore']],
  ['Machu Picchu', 'Machu Picchu', ['le Machu Picchu']],
  ['Grande Muraille de Chine', 'Grande Muraille de Chine', ['la Grande Muraille', 'Grande Muraille']],
  ["Arc de triomphe de l'Étoile", 'Arc de triomphe', ["l'Arc de triomphe"]],
  ['Mont-Saint-Michel', 'Mont-Saint-Michel', ['le Mont-Saint-Michel']],
  ['Château de Versailles', 'Château de Versailles', ['Versailles', 'le château de Versailles']],
  ['Cathédrale Notre-Dame de Paris', 'Notre-Dame de Paris', ['Notre-Dame', 'Notre Dame de Paris']],
  ['Cathédrale Saint-Basile-le-Bienheureux', 'Saint-Basile', ['Cathédrale Saint-Basile', 'Basile-le-Bienheureux']],
  ['Golden Gate Bridge', 'Golden Gate', ['Golden Gate Bridge', 'le Golden Gate']],
  ["Opéra de Sydney", 'Opéra de Sydney', ["l'Opéra de Sydney"]],
  ['Stonehenge', 'Stonehenge'],
  ['Empire State Building', 'Empire State Building'],
  ['Burj Khalifa', 'Burj Khalifa'],
  ['Parthénon', 'Parthénon', ['le Parthénon']],
  ['Alhambra (Grenade)', 'Alhambra', ["l'Alhambra"]],
  ['Atomium', 'Atomium', ["l'Atomium"]],
  ['Pyramide de Khéops', 'Pyramide de Khéops', ['Pyramides de Gizeh', 'Grande Pyramide', 'Pyramide de Kheops']],
].forEach(([title, a, accept]) => M.push({ theme: 'lieux-monuments', title, q: 'Quel est ce monument ?', a, accept }));

/* ===== LOGOS & MARQUES — "Quelle est cette marque ?" (logos only) ===== */
[
  ['Nike', 'Nike'],
  ['Adidas', 'Adidas'],
  ['Apple', 'Apple', ['Apple Inc']],
  ["McDonald's", "McDonald's", ['McDo', 'McDonalds']],
  ['Coca-Cola', 'Coca-Cola', ['Coca']],
  ['Starbucks', 'Starbucks'],
  ['Lacoste (entreprise)', 'Lacoste'],
  ['Chanel', 'Chanel'],
  ['Louis Vuitton', 'Louis Vuitton', ['Vuitton', 'LV']],
  ['Spotify', 'Spotify'],
  ['Netflix', 'Netflix'],
  ['Nintendo', 'Nintendo'],
  ['Google', 'Google'],
  ['Amazon (entreprise)', 'Amazon'],
  ['Mercedes-Benz', 'Mercedes', ['Mercedes-Benz']],
  ['BMW', 'BMW'],
  ['Audi', 'Audi'],
  ['Peugeot', 'Peugeot'],
  ['Renault', 'Renault'],
  ['IKEA', 'Ikea'],
  ['Carrefour (enseigne)', 'Carrefour'],
  ['The Lego Group', 'Lego'],
  ['Microsoft', 'Microsoft'],
  ['Puma (équipementier)', 'Puma'],
].forEach(([title, a, accept]) => M.push({ theme: 'logos-marques', title, q: 'Quelle est cette marque ?', a, accept, requireLogo: true }));

/* ---------- MOTEUR (repris de fetch-images.js) ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpGet(url, depth = 0) {
  return new Promise((resolve, reject) => {
    if (depth > 4) return reject(new Error('trop de redirections'));
    const req = https.get(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' }, timeout: 15000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(httpGet(new URL(res.headers.location, url).href, depth + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve(body));
    });
    req.on('timeout', () => req.destroy(new Error('timeout (15s)')));
    req.on('error', (e) => reject(new Error(e.code || e.message)));
  });
}

async function apiJson(params, tries = 0) {
  const url = `https://${WIKI}/w/api.php?action=query&format=json&redirects=1&` + params;
  try {
    const body = await httpGet(url);
    try { return JSON.parse(body); } catch (e) { throw new Error('réponse non-JSON (proxy/blocage réseau ?)'); }
  } catch (e) {
    // retry avec backoff sur rate-limit (429) ou timeout
    if ((/429|timeout/i.test(e.message)) && tries < 6) {
      await sleep(2500 * (tries + 1));
      return apiJson(params, tries + 1);
    }
    throw e;
  }
}

async function getThumb(title) {
  // plan A : image principale déclarée de la page
  const data = await apiJson(`prop=pageimages&piprop=thumbnail|name&pithumbsize=${THUMB}&titles=${encodeURIComponent(title)}`);
  const page = Object.values((data.query && data.query.pages) || {})[0];
  if (!page || page.missing !== undefined) throw new Error('page introuvable');
  if (page.thumbnail && page.thumbnail.source) return { src: page.thumbnail.source, name: page.pageimage || '' };

  // plan B : première image exploitable de la page (infobox)
  const imgs = await apiJson(`prop=images&imlimit=20&titles=${encodeURIComponent(title)}`);
  const p2 = Object.values((imgs.query && imgs.query.pages) || {})[0];
  const files = ((p2 && p2.images) || [])
    .map((i) => i.title)
    .filter((t) => /\.(png|jpe?g|webp|svg)$/i.test(t))
    .filter((t) => !/^Fichier:(Blason|Drapeau|Logo_de|Icon|Commons|Wiki|Disambig|Edit|Star|Flag|Map|Carte|Localisation)/i.test(t));
  if (!files.length) throw new Error('pas de pageimage ni image exploitable');
  const info = await apiJson(`prop=imageinfo&iiprop=url&iiurlwidth=${THUMB}&titles=${encodeURIComponent(files[0])}`);
  const f = Object.values((info.query && info.query.pages) || {})[0];
  const url2 = f && f.imageinfo && f.imageinfo[0] && (f.imageinfo[0].thumburl || f.imageinfo[0].url);
  if (!url2) throw new Error('image de secours illisible');
  return { src: url2, name: files[0] };
}

const norm = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');

// Pour les LOGOS : on pioche le fichier « …logo… » DONT LE NOM CONTIENT LA MARQUE
// (les pages Wikipédia embarquent plusieurs logos : autres marques, icônes de bots…).
// Mieux vaut ne rien mettre qu'un mauvais logo → on skippe si aucun fichier ne matche.
async function getLogo(title, brand) {
  const imgs = await apiJson(`prop=images&imlimit=50&titles=${encodeURIComponent(title)}`);
  const p = Object.values((imgs.query && imgs.query.pages) || {})[0];
  if (!p || p.missing !== undefined) throw new Error('page introuvable');
  const b = norm(brand);
  const files = ((p.images) || [])
    .map((i) => i.title.replace(/^Fichier:|^File:/i, ''))
    .filter((t) => /\.(png|jpe?g|webp|svg)$/i.test(t))
    .filter((t) => /logo/i.test(t))
    .filter((t) => !/disambig|commons|wiki|ambox|oojs|edit-|symbol|^icon|botop|arcade|music|_tv_|msn|alexa|prime/i.test(t))
    .filter((t) => norm(t).includes(b)); // le nom de fichier doit contenir la marque
  if (!files.length) throw new Error('aucun logo au nom de la marque sur la page');
  const info = await apiJson(`prop=imageinfo&iiprop=url&iiurlwidth=${THUMB}&titles=${encodeURIComponent('Fichier:' + files[0])}`);
  const f = Object.values((info.query && info.query.pages) || {})[0];
  const url = f && f.imageinfo && f.imageinfo[0] && (f.imageinfo[0].thumburl || f.imageinfo[0].url);
  if (!url) throw new Error('logo illisible');
  return { src: url, name: files[0] };
}

(async () => {
  console.log('Test de connectivité vers fr.wikipedia.org…');
  try { await getThumb('Tour Eiffel'); console.log('Connexion OK ✓\n'); }
  catch (e) {
    console.error(`\n❌ Impossible de joindre Wikipédia : ${e.message}`);
    console.error('→ Vérifie le réseau / le proxy TLS (NODE_TLS_REJECT_UNAUTHORIZED=0).');
    process.exit(1);
  }

  const themes = {};
  const fails = [];
  let added = 0, skipped = 0;

  for (const entry of M) {
    const fp = path.join(QDIR, entry.theme + '.json');
    if (!themes[entry.theme]) themes[entry.theme] = JSON.parse(fs.readFileSync(fp, 'utf8'));
    const t = themes[entry.theme];
    if (t.questions.some((q) => q.q === entry.q && q.a === entry.a)) { skipped++; continue; }

    try {
      const { src } = entry.requireLogo ? await getLogo(entry.title, entry.a) : await getThumb(entry.title);
      const q = { q: entry.q, visual: src, a: entry.a };
      if (entry.accept && entry.accept.length) q.accept = entry.accept;
      t.questions.push(q);
      added++;
      console.log(`✓ ${entry.theme} — ${entry.a}  [${src.split('/').pop()}]`);
    } catch (e) {
      fails.push(`${entry.title} (${entry.a}) → ${e.message}`);
      console.log(`✗ ${entry.a} : ${e.message}`);
    }
    await sleep(1500);
  }

  if (!DRY) {
    for (const [id, t] of Object.entries(themes)) {
      fs.writeFileSync(path.join(QDIR, id + '.json'), JSON.stringify(t, null, 2) + '\n');
    }
  }

  console.log(`\n===== BILAN =====`);
  console.log(`Ajoutées : ${added} | Déjà présentes : ${skipped} | Échecs/écartées : ${fails.length}${DRY ? '  [DRY-RUN : rien écrit]' : ''}`);
  if (fails.length) { console.log(`\nÉcartées / à traiter :`); fails.forEach((f) => console.log('  - ' + f)); }
  console.log(`\nPense à redémarrer : docker compose restart rafale`);
})();
