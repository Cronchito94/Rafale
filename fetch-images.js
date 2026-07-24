/* ============================================================
   RAFALE — Import d'images de personnages via l'API Fandom
   ------------------------------------------------------------
   Usage (sur le serveur, avec internet) :
     node fetch-images.js            → tout importer
     node fetch-images.js --dry-run  → tester sans rien écrire

   Dans Docker :
     docker compose exec rafale node fetch-images.js
     docker compose restart rafale

   Le script interroge l'API officielle MediaWiki de chaque wiki
   (action=query&prop=pageimages) pour récupérer l'image principale
   de chaque page de personnage, puis ajoute les questions dans les
   fichiers questions/*.json. Il est idempotent : relancer ne crée
   pas de doublons. Les échecs sont listés à la fin → à ajouter à la
   main via /admin.
   ============================================================ */
const fs = require('fs');
const path = require('path');

const QDIR = path.join(__dirname, 'questions');
const DRY = process.argv.includes('--dry-run');
const THUMB = 600;

/* ---------- MANIFESTE ----------
   { wiki, title (titre EXACT ou redirection de la page wiki),
     theme (fichier json), q, a, accept? } */
const M = [];

/* ===== THE WITCHER (30) — witcher.fandom.com ===== */
const W = 'witcher.fandom.com';
[
  ['Geralt of Rivia', 'Geralt', ['Geralt de Riv']],
  ['Yennefer of Vengerberg', 'Yennefer'],
  ['Triss Merigold', 'Triss', ['Triss Merigold']],
  ['Ciri', 'Ciri', ['Cirilla']],
  ['Vesemir', 'Vesemir'],
  ['Lambert', 'Lambert'],
  ['Eskel', 'Eskel'],
  ['Dandelion', 'Jaskier', ['Dandelion']],
  ['Zoltan Chivay', 'Zoltan', ['Zoltan Chivay']],
  ['Emhyr var Emreis', 'Emhyr', ['Emhyr var Emreis']],
  ['Sigismund Dijkstra', 'Dijkstra', ['Sigismund Dijkstra']],
  ['Philippa Eilhart', 'Philippa', ['Philippa Eilhart']],
  ['Keira Metz', 'Keira Metz', ['Keira']],
  ['Letho', 'Letho'],
  ['Gaunter O\'Dimm', 'Gaunter O\'Dimm', ['ODimm', 'Le Miroir', 'Master Mirror']],
  ['Olgierd von Everec', 'Olgierd', ['Olgierd von Everec']],
  ['Phillip Strenger', 'Le Baron Sanglant', ['Baron Sanglant', 'Phillip Strenger', 'Le Baron']],
  ['Anna Henrietta', 'Anna Henrietta', ['Anarietta']],
  ['Regis', 'Regis'],
  ['Dettlaff van der Eretein', 'Dettlaff'],
  ['Crach an Craite', 'Crach', ['Crach an Craite']],
  ['Cerys an Craite', 'Cerys', ['Cerys an Craite']],
  ['Hjalmar an Craite', 'Hjalmar', ['Hjalmar an Craite']],
  ['Ermion', 'Ermion', ['Mousesack']],
  ['Radovid V', 'Radovid', ['Radovid V']],
  ['Vernon Roche', 'Vernon Roche', ['Roche']],
  ['Priscilla', 'Priscilla'],
  ['Shani', 'Shani'],
  ['Avallac\'h', 'Avallac\'h', ['Avallach']],
  ['Eredin Bréacc Glas', 'Eredin', ['Le Roi de la Chasse Sauvage']],
].forEach(([title, a, accept]) => M.push({ wiki: W, title, theme: 'witcher-got', q: 'Qui est ce personnage (The Witcher) ?', a, accept }));

/* ===== GAME OF THRONES (30) — gameofthrones.fandom.com ===== */
const G = 'gameofthrones.fandom.com';
[
  ['Jon Snow', 'Jon Snow', ['Jon']],
  ['Daenerys Targaryen', 'Daenerys', ['Daenerys Targaryen', 'Khaleesi']],
  ['Tyrion Lannister', 'Tyrion', ['Tyrion Lannister']],
  ['Cersei Lannister', 'Cersei', ['Cersei Lannister']],
  ['Jaime Lannister', 'Jaime', ['Jaime Lannister']],
  ['Arya Stark', 'Arya', ['Arya Stark']],
  ['Sansa Stark', 'Sansa', ['Sansa Stark']],
  ['Bran Stark', 'Bran', ['Bran Stark', 'Brandon Stark']],
  ['Eddard Stark', 'Ned Stark', ['Ned', 'Eddard Stark', 'Eddard']],
  ['Catelyn Stark', 'Catelyn', ['Catelyn Stark']],
  ['Robb Stark', 'Robb', ['Robb Stark']],
  ['Theon Greyjoy', 'Theon', ['Theon Greyjoy']],
  ['Joffrey Baratheon', 'Joffrey', ['Joffrey Baratheon']],
  ['Tywin Lannister', 'Tywin', ['Tywin Lannister']],
  ['Stannis Baratheon', 'Stannis', ['Stannis Baratheon']],
  ['Melisandre', 'Mélisandre', ['Melisandre', 'La femme rouge']],
  ['Davos Seaworth', 'Davos', ['Davos Seaworth']],
  ['Brienne of Tarth', 'Brienne', ['Brienne de Torth', 'Brienne de Tarth']],
  ['Jorah Mormont', 'Jorah', ['Jorah Mormont']],
  ['Varys', 'Varys', ['L\'Araignee']],
  ['Petyr Baelish', 'Littlefinger', ['Petyr Baelish', 'Baelish']],
  ['Sandor Clegane', 'Le Limier', ['Sandor Clegane', 'The Hound', 'Sandor']],
  ['Gregor Clegane', 'La Montagne', ['Gregor Clegane', 'The Mountain', 'Gregor']],
  ['Samwell Tarly', 'Sam', ['Samwell', 'Samwell Tarly']],
  ['Ygritte', 'Ygritte', ['Ygrid']],
  ['Ramsay Bolton', 'Ramsay', ['Ramsay Bolton', 'Ramsay Snow']],
  ['Tormund', 'Tormund'],
  ['Oberyn Martell', 'Oberyn', ['Oberyn Martell', 'La Vipere Rouge']],
  ['Missandei', 'Missandei'],
  ['Night King', 'Le Roi de la Nuit', ['Roi de la Nuit', 'Night King']],
].forEach(([title, a, accept]) => M.push({ wiki: G, title, theme: 'witcher-got', q: 'Qui est ce personnage (Game of Thrones) ?', a, accept }));

/* ===== JEUX VIDÉO (27) — "de quel jeu vient ce personnage ?" ===== */
[
  ['fallout.fandom.com', 'Vault Boy', 'Fallout'],
  ['halo.fandom.com', 'John-117', 'Halo', ['Master Chief']],
  ['godofwar.fandom.com', 'Kratos', 'God of War', ['GOW']],
  ['bioshock.fandom.com', 'Big Daddy', 'BioShock'],
  ['half-life.fandom.com', 'GLaDOS', 'Portal'],
  ['reddead.fandom.com', 'Arthur Morgan', 'Red Dead Redemption 2', ['Red Dead', 'RDR2', 'Red Dead Redemption']],
  ['thelastofus.fandom.com', 'Ellie', 'The Last of Us', ['TLOU']],
  ['elderscrolls.fandom.com', 'Alduin', 'Skyrim', ['The Elder Scrolls', 'Elder Scrolls']],
  ['metalgear.fandom.com', 'Solid Snake', 'Metal Gear Solid', ['Metal Gear', 'MGS']],
  ['finalfantasy.fandom.com', 'Cloud Strife', 'Final Fantasy VII', ['Final Fantasy', 'FF7', 'FFVII']],
].forEach(([wiki, title, a, accept]) => M.push({ wiki, title, theme: 'jeux-video', q: 'De quel jeu vient ce personnage ?', a, accept }));
// question spéciale : identifier le personnage lui-même
M.push({ wiki: 'finalfantasy.fandom.com', title: 'Sephiroth', theme: 'jeux-video', q: 'Qui est ce célèbre antagoniste de Final Fantasy VII ?', a: 'Sephiroth', accept: ['Sefiroth'] });
[
  ['horizon.fandom.com', 'Aloy', 'Horizon Zero Dawn', ['Horizon']],
  ['nier.fandom.com', '2B', 'NieR: Automata', ['Nier', 'Nier Automata']],
  ['overwatch.fandom.com', 'Tracer', 'Overwatch'],
  ['crashbandicoot.fandom.com', 'Crash Bandicoot', 'Crash Bandicoot', ['Crash']],
  ['spyro.fandom.com', 'Spyro the Dragon (character)|Spyro the Dragon|Spyro', 'Spyro'],
  ['borderlands.fandom.com', 'Claptrap', 'Borderlands'],
  ['assassinscreed.fandom.com', 'Ezio Auditore da Firenze', 'Assassin\'s Creed', ['AC', 'Assassins Creed']],
  ['gearsofwar.fandom.com', 'Marcus Fenix', 'Gears of War', ['Gears']],
  ['doom.fandom.com', 'Doom Slayer', 'Doom'],
  ['deadspace.fandom.com', 'Isaac Clarke', 'Dead Space'],
  ['deathstranding.fandom.com', 'Sam Porter Bridges', 'Death Stranding'],
  ['ghostoftsushima.fandom.com', 'Jin Sakai', 'Ghost of Tsushima'],
  ['cyberpunk.fandom.com', 'Johnny Silverhand', 'Cyberpunk 2077', ['Cyberpunk']],
  ['mortalkombat.fandom.com', 'Scorpion (Mortal Kombat)|Hanzo Hasashi|Scorpion', 'Mortal Kombat', ['MK']],
  ['zelda.fandom.com', 'Link', 'Zelda', ['The Legend of Zelda']],
  ['residentevil.fandom.com', 'Leon Scott Kennedy', 'Resident Evil', ['RE']],
].forEach(([wiki, title, a, accept]) => M.push({ wiki, title, theme: 'jeux-video', q: 'De quel jeu vient ce personnage ?', a, accept }));

/* ===== FILMS & SÉRIES (45) — "qui est ce personnage ?" ===== */
[
  ['marvelcinematicuniverse.fandom.com', 'Iron Man', 'Iron Man', ['Tony Stark']],
  ['marvelcinematicuniverse.fandom.com', 'Thanos', 'Thanos'],
  ['marvelcinematicuniverse.fandom.com', 'Loki', 'Loki'],
  ['marvelcinematicuniverse.fandom.com', 'Thor', 'Thor'],
  ['marvelcinematicuniverse.fandom.com', 'Captain America', 'Captain America', ['Steve Rogers']],
  ['marvelcinematicuniverse.fandom.com', 'Spider-Man', 'Spider-Man', ['Peter Parker', 'Spiderman']],
  ['marvelcinematicuniverse.fandom.com', 'Groot', 'Groot'],
  ['harrypotter.fandom.com', 'Harry Potter', 'Harry Potter', ['Harry']],
  ['harrypotter.fandom.com', 'Hermione Granger', 'Hermione', ['Hermione Granger']],
  ['harrypotter.fandom.com', 'Severus Snape', 'Rogue', ['Severus Rogue', 'Snape', 'Severus Snape']],
  ['harrypotter.fandom.com', 'Albus Dumbledore', 'Dumbledore', ['Albus Dumbledore']],
  ['harrypotter.fandom.com', 'Tom Riddle', 'Voldemort', ['Lord Voldemort', 'Tom Jedusor']],
  ['harrypotter.fandom.com', 'Rubeus Hagrid', 'Hagrid', ['Rubeus Hagrid']],
  ['harrypotter.fandom.com', 'Dobby', 'Dobby'],
  ['starwars.fandom.com', 'Anakin Skywalker', 'Dark Vador', ['Darth Vader', 'Vador', 'Anakin']],
  ['starwars.fandom.com', 'Yoda', 'Yoda', ['Maitre Yoda']],
  ['starwars.fandom.com', 'Chewbacca', 'Chewbacca', ['Chewie']],
  ['starwars.fandom.com', 'R2-D2', 'R2-D2', ['R2D2']],
  ['starwars.fandom.com', 'Han Solo', 'Han Solo'],
  ['starwars.fandom.com', 'Grogu', 'Grogu', ['Bebe Yoda', 'Baby Yoda']],
  ['lotr.fandom.com', 'Gandalf', 'Gandalf'],
  ['lotr.fandom.com', 'Gollum', 'Gollum', ['Smeagol']],
  ['lotr.fandom.com', 'Legolas', 'Legolas'],
  ['lotr.fandom.com', 'Frodo Baggins', 'Frodon', ['Frodo', 'Frodon Sacquet']],
  ['disney.fandom.com', 'Elsa', 'Elsa', ['La Reine des Neiges']],
  ['pixar.fandom.com', 'Buzz Lightyear', 'Buzz l\'Éclair', ['Buzz', 'Buzz Lightyear']],
  ['pixar.fandom.com', 'WALL-E', 'WALL-E', ['Wall-E', 'Walle']],
  ['shrek.fandom.com', 'Shrek (character)|Shrek (Shrek)|Shrek', 'Shrek'],
  ['despicableme.fandom.com', 'Gru', 'Gru', ['Felonious Gru']],
  ['kungfupanda.fandom.com', 'Po', 'Po', ['Kung Fu Panda']],
  ['simpsons.fandom.com', 'Homer Simpson', 'Homer Simpson', ['Homer']],
  ['simpsons.fandom.com', 'Bart Simpson', 'Bart Simpson', ['Bart']],
  ['breakingbad.fandom.com', 'Walter White', 'Walter White', ['Walter', 'Heisenberg']],
  ['breakingbad.fandom.com', 'Jesse Pinkman', 'Jesse Pinkman', ['Jesse']],
  ['breakingbad.fandom.com', 'Saul Goodman', 'Saul Goodman', ['Saul']],
  ['strangerthings.fandom.com', 'Eleven', 'Eleven', ['Onze', 'El']],
  ['strangerthings.fandom.com', 'Vecna', 'Vecna'],
  ['lacasadepapel.fandom.com', 'Sergio Marquina|The Professor|Professor', 'Le Professeur', ['Professeur', 'El Profesor', 'Sergio']],
  ['walkingdead.fandom.com', 'Rick Grimes (TV Universe)|Rick Grimes', 'Rick Grimes', ['Rick']],
  ['walkingdead.fandom.com', 'Daryl Dixon (TV Universe)|Daryl Dixon', 'Daryl Dixon', ['Daryl']],
  ['walkingdead.fandom.com', 'Negan Smith (TV Universe)|Negan (TV Universe)|Negan Smith', 'Negan'],
  ['vikings.fandom.com', 'Ragnar Lothbrok', 'Ragnar', ['Ragnar Lothbrok']],
  ['peakyblinders.fandom.com', 'Thomas Shelby', 'Thomas Shelby', ['Tommy Shelby', 'Tommy']],
  ['prisonbreak.fandom.com', 'Michael Scofield', 'Michael Scofield', ['Scofield']],
  ['dexter.fandom.com', 'Dexter Morgan', 'Dexter', ['Dexter Morgan']],
  ['pirates.fandom.com', 'Jack Sparrow', 'Jack Sparrow', ['Capitaine Jack Sparrow']],
  ['pirates.fandom.com', 'Davy Jones', 'Davy Jones'],
  ['matrix.fandom.com', 'Neo', 'Neo'],
  ['backtothefuture.fandom.com', 'Marty McFly', 'Marty McFly', ['Marty']],
  ['backtothefuture.fandom.com', 'Emmett Brown', 'Doc', ['Doc Brown', 'Emmett Brown']],
  ['thehungergames.fandom.com', 'Katniss Everdeen', 'Katniss', ['Katniss Everdeen']],
].forEach(([wiki, title, a, accept]) => M.push({ wiki, title, theme: 'cinema-series', q: 'Qui est ce personnage ?', a, accept }));

/* ===== MANGA & ANIMÉ (24 images) ===== */
[
  // Qui est ce personnage ?
  ['naruto.fandom.com', 'Naruto Uzumaki', 'perso', 'Naruto', ['Naruto Uzumaki']],
  ['naruto.fandom.com', 'Kakashi Hatake', 'perso', 'Kakashi', ['Kakashi Hatake']],
  ['naruto.fandom.com', 'Itachi Uchiha', 'perso', 'Itachi', ['Itachi Uchiwa', 'Itachi Uchiha']],
  ['onepiece.fandom.com', 'Monkey D. Luffy', 'perso', 'Luffy', ['Monkey D Luffy']],
  ['onepiece.fandom.com', 'Roronoa Zoro', 'perso', 'Zoro', ['Roronoa Zoro']],
  ['onepiece.fandom.com', 'Shanks', 'perso', 'Shanks', ['Le Roux']],
  ['dragonball.fandom.com', 'Goku', 'perso', 'Goku', ['Son Goku', 'Sangoku']],
  ['dragonball.fandom.com', 'Vegeta', 'perso', 'Vegeta'],
  ['dragonball.fandom.com', 'Frieza', 'perso', 'Freezer', ['Frieza']],
  ['attackontitan.fandom.com', 'Eren Yeager', 'perso', 'Eren', ['Eren Yeager', 'Eren Jaeger']],
  ['attackontitan.fandom.com', 'Levi Ackerman', 'perso', 'Livaï', ['Livai', 'Levi', 'Levi Ackerman']],
  ['attackontitan.fandom.com', 'Mikasa Ackerman', 'perso', 'Mikasa', ['Mikasa Ackerman']],
  ['jujutsu-kaisen.fandom.com', 'Satoru Gojo', 'perso', 'Gojo', ['Satoru Gojo', 'Gojo Satoru']],
  ['myheroacademia.fandom.com', 'All Might', 'perso', 'All Might', ['Allmight']],
  ['onepunchman.fandom.com', 'Saitama', 'perso', 'Saitama', ['One Punch Man']],
  ['hunterxhunter.fandom.com', 'Killua Zoldyck', 'perso', 'Killua', ['Kirua', 'Killua Zoldyck']],
  // Quel est cet animé ?
  ['kimetsu-no-yaiba.fandom.com', 'Tanjiro Kamado', 'anime', 'Demon Slayer', ['Kimetsu no Yaiba']],
  ['deathnote.fandom.com', 'L', 'anime', 'Death Note'],
  ['bleach.fandom.com', 'Ichigo Kurosaki', 'anime', 'Bleach'],
  ['fma.fandom.com', 'Edward Elric', 'anime', 'Fullmetal Alchemist', ['FMA', 'Full Metal Alchemist']],
  ['spy-x-family.fandom.com', 'Anya Forger', 'anime', 'Spy x Family', ['SpyxFamily', 'Spy Family']],
  ['sailormoon.fandom.com', 'Usagi Tsukino', 'anime', 'Sailor Moon'],
  ['pokemon.fandom.com', 'Ash Ketchum', 'anime', 'Pokémon', ['Pokemon']],
  ['myheroacademia.fandom.com', 'Izuku Midoriya', 'anime', 'My Hero Academia', ['MHA']],
].forEach(([wiki, title, mode, a, accept]) => M.push({
  wiki, title, theme: 'manga-anime',
  q: mode === 'perso' ? 'Qui est ce personnage ?' : 'De quel animé vient ce personnage ?',
  a, accept,
}));

/* ===== AJOUTS 2026 — nouveaux personnages (images) ===== */
// Manga & Animé — "Qui est ce personnage ?"
[
  ['onepiece.fandom.com', 'Sanji', 'Sanji', ['Vinsmoke Sanji']],
  ['onepiece.fandom.com', 'Nami', 'Nami'],
  ['naruto.fandom.com', 'Sasuke Uchiha', 'Sasuke', ['Sasuke Uchiwa', 'Sasuke Uchiha']],
  ['naruto.fandom.com', 'Madara Uchiha', 'Madara', ['Madara Uchiwa', 'Madara Uchiha']],
  ['dragonball.fandom.com', 'Piccolo', 'Piccolo', ['Petit Coeur']],
  ['kimetsu-no-yaiba.fandom.com', 'Nezuko Kamado', 'Nezuko', ['Nezuko Kamado']],
  ['jujutsu-kaisen.fandom.com', 'Yuji Itadori', 'Yuji', ['Itadori', 'Yuji Itadori']],
  ['hunterxhunter.fandom.com', 'Gon Freecss', 'Gon', ['Gon Freecss']],
].forEach(([wiki, title, a, accept]) => M.push({ wiki, title, theme: 'manga-anime', q: 'Qui est ce personnage ?', a, accept }));

// Cinéma & Séries — "Qui est ce personnage ?"
[
  ['marvelcinematicuniverse.fandom.com', 'Hulk', 'Hulk', ['Bruce Banner']],
  ['marvelcinematicuniverse.fandom.com', 'Doctor Strange', 'Docteur Strange', ['Doctor Strange', 'Strange']],
  ['marvelcinematicuniverse.fandom.com', 'Black Panther', 'Black Panther', ['T\'Challa', 'Tchalla']],
  ['marvelcinematicuniverse.fandom.com', 'Star-Lord', 'Star-Lord', ['Peter Quill', 'Star Lord']],
  ['starwars.fandom.com', 'Luke Skywalker', 'Luke Skywalker', ['Luke']],
  ['starwars.fandom.com', 'Obi-Wan Kenobi', 'Obi-Wan Kenobi', ['Obi-Wan', 'Obi Wan', 'Kenobi']],
  ['starwars.fandom.com', 'Kylo Ren', 'Kylo Ren', ['Ben Solo', 'Kylo']],
  ['harrypotter.fandom.com', 'Ron Weasley', 'Ron Weasley', ['Ron']],
  ['harrypotter.fandom.com', 'Draco Malfoy', 'Drago Malefoy', ['Draco Malfoy', 'Malefoy', 'Drago', 'Malfoy']],
].forEach(([wiki, title, a, accept]) => M.push({ wiki, title, theme: 'cinema-series', q: 'Qui est ce personnage ?', a, accept }));

// Jeux vidéo — "De quel jeu vient ce personnage ?"
[
  ['mario.fandom.com', 'Mario', 'Super Mario', ['Mario']],
  ['sonic.fandom.com', 'Sonic the Hedgehog', 'Sonic', ['Sonic the Hedgehog']],
  ['kirby.fandom.com', 'Kirby', 'Kirby'],
  ['streetfighter.fandom.com', 'Ryu', 'Street Fighter', ['Street Fighter II']],
  ['minecraft.fandom.com', 'Steve', 'Minecraft'],
].forEach(([wiki, title, a, accept]) => M.push({ wiki, title, theme: 'jeux-video', q: 'De quel jeu vient ce personnage ?', a, accept }));

/* ---------- MOTEUR ---------- */
const https = require('https');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

// GET https natif (compatible toutes versions de Node), suit les redirections
function httpGet(url, depth = 0) {
  return new Promise((resolve, reject) => {
    if (depth > 4) return reject(new Error('trop de redirections'));
    const req = https.get(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' }, timeout: 15000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, url).href;
        return resolve(httpGet(next, depth + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve(body));
    });
    req.on('timeout', () => { req.destroy(new Error('timeout (15s)')); });
    req.on('error', (e) => reject(new Error(e.code || e.message)));
  });
}

async function apiJson(wiki, params) {
  const url = `https://${wiki}/api.php?action=query&format=json&redirects=1&` + params;
  const body = await httpGet(url);
  try { return JSON.parse(body); } catch (e) { throw new Error('réponse non-JSON (proxy/blocage réseau ?)'); }
}

async function getThumb(wiki, titleSpec) {
  const candidates = String(titleSpec).split('|');
  let lastErr;
  for (const title of candidates) {
    try { return await getThumbOne(wiki, title.trim()); }
    catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('aucun titre candidat valable');
}

async function getThumbOne(wiki, title) {
  // plan A : l'image principale déclarée de la page
  const data = await apiJson(wiki, `prop=pageimages&piprop=thumbnail&pithumbsize=${THUMB}&titles=${encodeURIComponent(title)}`);
  const page = Object.values((data.query && data.query.pages) || {})[0];
  if (!page || page.missing !== undefined) throw new Error('page introuvable sur le wiki');
  const src = page.thumbnail && page.thumbnail.source;
  if (src) return src;

  // plan B : première image exploitable de la page (généralement l'infobox)
  const imgs = await apiJson(wiki, `prop=images&imlimit=15&titles=${encodeURIComponent(title)}`);
  const p2 = Object.values((imgs.query && imgs.query.pages) || {})[0];
  const files = ((p2 && p2.images) || [])
    .map((i) => i.title)
    .filter((t) => /\.(png|jpe?g|webp)$/i.test(t))
    .filter((t) => !/site-|logo|icon|flag|wiki|button|arrow|star|edit/i.test(t));
  if (!files.length) throw new Error("pas d'image principale ni d'image exploitable sur la page");

  const info = await apiJson(wiki, `prop=imageinfo&iiprop=url&iiurlwidth=${THUMB}&titles=${encodeURIComponent(files[0])}`);
  const f = Object.values((info.query && info.query.pages) || {})[0];
  const url2 = f && f.imageinfo && f.imageinfo[0] && (f.imageinfo[0].thumburl || f.imageinfo[0].url);
  if (!url2) throw new Error('image de secours illisible');
  return url2 + '::fallback';
}

(async () => {
  // test de connectivité avant de commencer
  console.log('Test de connectivité vers Fandom…');
  try {
    await getThumb('gameofthrones.fandom.com', 'Jon Snow');
    console.log('Connexion OK ✓\n');
  } catch (e) {
    console.error(`\n❌ Impossible de joindre les wikis Fandom : ${e.message}`);
    console.error('Causes possibles : pas d\'accès internet, proxy/pare-feu d\'entreprise qui bloque fandom.com, ou DNS.');
    console.error('→ Lance ce script depuis une machine avec accès libre (HomeSRV, VPS), les JSON générés se copient ensuite.');
    process.exit(1);
  }
  const themes = {};
  const fails = [];
  let added = 0, skipped = 0;

  for (const entry of M) {
    const fp = path.join(QDIR, entry.theme + '.json');
    if (!themes[entry.theme]) themes[entry.theme] = JSON.parse(fs.readFileSync(fp, 'utf8'));
    const t = themes[entry.theme];

    // idempotence : même question + même réponse déjà présente ?
    if (t.questions.some((q) => q.q === entry.q && q.a === entry.a)) { skipped++; continue; }

    try {
      let img = await getThumb(entry.wiki, entry.title);
      const viaFallback = img.endsWith('::fallback');
      if (viaFallback) img = img.slice(0, -10);
      const q = { q: entry.q, visual: img, a: entry.a };
      if (entry.accept && entry.accept.length) q.accept = entry.accept;
      t.questions.push(q);
      added++;
      console.log(`✓ ${entry.theme} — ${entry.a}${viaFallback ? '  (image de secours → vérifie via /preview)' : ''}`);
    } catch (e) {
      fails.push(`${entry.wiki} / "${entry.title}" (${entry.a}) → ${e.message}`);
      console.log(`✗ ${entry.a} : ${e.message}`);
    }
    await sleep(300); // on ménage les serveurs Fandom
  }

  if (!DRY) {
    for (const [id, t] of Object.entries(themes)) {
      fs.writeFileSync(path.join(QDIR, id + '.json'), JSON.stringify(t, null, 2) + '\n');
    }
  }

  console.log(`\n===== BILAN =====`);
  console.log(`Ajoutées : ${added} | Déjà présentes : ${skipped} | Échecs : ${fails.length}${DRY ? '  [DRY-RUN : rien écrit]' : ''}`);
  if (fails.length) {
    console.log(`\nÀ ajouter manuellement via /admin (image introuvable) :`);
    fails.forEach((f) => console.log('  - ' + f));
  }
  console.log(`\nPense à redémarrer : docker compose restart rafale`);
})();
