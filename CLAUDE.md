# RAFALE ⚡ — quiz de rapidité multijoueur

Quiz temps réel façon PopSauce, auto-hébergé sur HomeSRV (Docker). Le premier qui
trouve marque le plus de points ; barème dégressif par rang. Fautes de frappe et
accents tolérés.

> Note : le code interne s'appelle encore parfois « RIPOSTE » (nom `package.json`,
> commentaire d'en-tête de `server.js`). C'est le même projet que RAFALE.

## Stack

- **Backend** : Node.js + Express + Socket.IO (un seul fichier, `server.js`).
- **Frontend** : HTML/CSS/JS vanilla, une seule page (`public/index.html`), pas de
  build, pas de framework. Socket.IO servi par `/socket.io/socket.io.js`.
- **Données** : les thèmes sont des fichiers JSON dans `questions/`. L'état des parties
  (rooms) vit **en mémoire** et disparaît au restart. Seuls les **comptes joueurs et
  leurs stats** sont en base : SQLite (`node:sqlite`, intégré à Node ≥ 22, image Docker en Node 24) dans
  `data/rafale.db` (volume Docker, exclu de git — à sauvegarder).
- **Déploiement** : Docker Compose. Image buildée localement depuis le `Dockerfile`
  (pas de registre distant → pas de `docker push/pull`).

## Lancer / déployer

```bash
# Prod (HomeSRV) : rebuild image + redémarrage
docker compose up -d --build

# Après simple édition d'un thème JSON (volume monté) : pas besoin de rebuild
docker compose restart rafale

# Dev local sans Docker
npm install && npm start   # → http://localhost:8091
```

- Port : conteneur `8091`, exposé sur l'hôte en `80` (voir `docker-compose.yml`).
- Vérifier après déploiement : `docker compose ps` + `docker compose logs --tail 20`
  (chaque thème chargé s'affiche au démarrage), puis un GET sur `/` doit renvoyer 200.

## Structure

| Chemin | Rôle |
|---|---|
| `server.js` | Serveur complet : Socket.IO (jeu temps réel) **et** API REST `/api/*` (admin). |
| `db.js` | Comptes joueurs (pseudo + code 6 chiffres) et statistiques (SQLite). |
| `public/profil.html` | Page `/profil` : profil d'un joueur, badges, classement général. |
| `data/rafale.db` | Base des comptes/stats (volume Docker, **jamais dans git**). |
| `public/index.html` | Toute l'appli joueur (accueil, lobby, jeu, podium) : HTML + CSS + JS inline. |
| `public/admin.html` | Éditeur de questions (`/admin`, protégé par mot de passe). |
| `public/preview.html` | Prévisualisation (`/preview`). |
| `public/skin.css`, `public/skin.js` | Habillage Noël / classique, partagé par les 3 pages. |
| `public/sons.js` | Sons du jeu, module autonome (voir « Sons ») — retirable en 1 ligne. |
| `public/img/` | Images locales des questions (volume Docker, persistant). |
| `questions/*.json` | Un fichier = un thème. Volume Docker, éditable à chaud. |
| `sondages/*.json` | Questions du mode « Grand Sondage ». Volume Docker, éditable à chaud (restart). |
| `fetch-images.js` | Script d'import d'images (monté en direct dans le conteneur). |
| `cache-images.js` | Télécharge les images externes des thèmes dans `public/img/cache/` (voir « Images »). |
| `gen-drapeaux.js` | Générateur du thème Drapeaux. |

## Modèle de données d'un thème

```json
{
  "id": "mon-theme",          // [a-z0-9-], doit matcher le nom de fichier
  "name": "Mon Thème",
  "emoji": "🔥",
  "weight": 2,                // optionnel, défaut 1 — voir « Difficulté & tirage »
  "questions": [
    { "q": "Question ?", "a": "Réponse",
      "accept": ["variante"], "visual": "🇫🇷", "detail": "anecdote au reveal" }
  ]
}
```

`accept`, `visual`, `detail`, `zoom` sont optionnels. `visual` = emoji/texte court, une URL
`https://…`, ou un chemin `/img/…`. Les emojis drapeaux sont convertis en images via
flagcdn.com côté client (ils ne s'affichent pas sous Windows).

`zoom` (questions « devine le logo/l'image ») : `{ "x": 30, "y": 40, "scale": 4 }` —
seule une partie de l'image est montrée, grossie `scale` fois autour du point (x %, y %).
Le client dézoome linéairement jusqu'à 40 % du grossissement à la fin du chrono ;
l'image entière n'apparaît qu'au reveal. Réglable dans `/admin` (curseurs + aperçu,
clic sur l'image pour viser), aperçu dans `/preview`. Viser une zone **sans le nom
écrit** de la marque.

## Difficulté & tirage (important)

- **Pas de champ « difficulty », pas de sélecteur dans le lobby.** La difficulté est
  portée UNIQUEMENT par le thème où vit la question, plus l'étalement naturel interne.
- **Grand Public** (`grand-public.json`, `weight: 2`) = questions faciles/moyennes de
  culture générale, « tout le monde a la réponse », ça joue à la vitesse (~250 q).
- **Thèmes spécifiques** = moyen/difficile, il faut connaître le sujet. Une question
  trop facile pour un thème spé se **descend** vers Grand Public.
- **Noël** (`noel.json`) : culture G de Noël (chansons, films grand public — pas de
  téléfilms —, traditions). Coché par défaut à la création d'un salon s'il existe
  (`createRoom` dans server.js) ; retirer ce défaut après les fêtes si besoin.
- **Disney** (`disney.json`) : 52 questions texte + 34 images de personnages (portraits
  « Profile » du wiki disney.fandom.com, version animée uniquement). Aucune question
  texte ne nomme un personnage qui est la réponse d'une question image.
- **Drapeaux** (194) est laissé tel quel (mélange naturel facile/moyen/difficile).
- **Tirage pondéré** (`buildDeck`) : round-robin qui émet `weight` questions par thème
  et par tour (défaut 1). Un `weight` plus élevé = thème plus présent dans la partie —
  c'est le seul mécanisme qui rend Grand Public « un peu plus présent » (le volume seul
  ne suffit pas, le round-robin donnant sinon 1 question/thème quelle que soit sa taille).
- **Discipline des `accept[]`** (matching = normalisation accents/espaces + Levenshtein,
  tolérance 0 si réponse <5 car., 1 si 5–7, 2 si ≥8) : nom de famille seul en `a`,
  variantes FR/EN, formes avec/sans article, nombres en chiffres + toutes lettres,
  réponses courtes toujours couvertes. Éviter les réponses ambiguës.

## Mode « Grand Sondage » (2 équipes)

Jeu à part, choisi dans le salon sous « Mode de jeu » : « ⚡ Rafale » (le quiz de rapidité)
ou « 📊 Grand Sondage » (`settings.game = 'quiz' | 'sondage'`, manches :
`settings.sdRounds` 3/5/7). Il reprend le principe classique du jeu de sondage télévisé
(deviner les réponses les plus populaires) mais **pas** le nom, le générique ni
l'habillage d'une émission : garder notre nom et le look Rafale.

- **Admin** : onglet « 📊 Sondages » de `/admin` (API `/api/sondages`, `cleanSdQuestion`) :
  consulter, créer des jeux de questions, ajouter / modifier / supprimer des sondages.
  Un fichier = un jeu de questions (`SD_BANKS`) ; l'hôte choisit le jeu dans le salon
  (`settings.sdBank` : `all` ou un id, `sdPool`). **Seul `sondages/sondages.json` est dans
  git** (`.gitignore`) : les jeux créés sur le serveur (ex. Aliecom, internes) n'en sortent pas.
- Format `sondages/*.json` : `{ id, name, emoji, questions: [{ q, answers: [{ a, pts,
  accept? }] }] }`. `pts` = popularité **estimée** sur 100 (pas un vrai sondage) ;
  8 réponses max affichées, 3 min. `SONDAGES_DIR` (env) pour les tests.
  **Jeu « personnes »** (vrai sondage interne, ex. Aliecom via Microsoft Forms) : champs de
  jeu `"unite": "personnes"` et `"sondes": 10` → `pts` = nombre de personnes ayant donné la
  réponse (gardée si citée ≥ 2 fois), affiché « 7 👤 » / « (7 pers.) » au lieu d'un score
  sur 100, et 1 point par personne. `sdPool` recopie l'unité sur chaque question
  (`sdPtsLabel`) ; `/admin` affiche « citations » au lieu de « total / 100 ».
- **Installation** `settings.sdSetup` : `perso` (chacun son téléphone) ou `plateau`
  (écran télé + **1 appareil par équipe**). En plateau, chaque équipe a une liste de joueurs
  `settings.teams.roster[t]` (saisie dans le salon par l'appareil de l'équipe ou l'hôte,
  `setRoster`) ; « qui parle » est un nom de cette liste et l'appareil de l'équipe tape la
  réponse. Abstractions : `sdSpeakers` / `sdNextMember` (jetons = id de socket en perso,
  nom en plateau), `sdSpeakerName`, `sdAnswerers`. Pas de stats en plateau.
- **Écran télé** : `/?ecran=CODE` → `watchRoom` (spectateur : rejoint le canal du salon
  mais pas `room.players`), `body.tv` masque saisie/chat/commandes et agrandit le plateau.
  Marche aussi pour le quiz Rafale.
- Déroulé (section « MODE GRAND SONDAGE » de server.js, état dans `room.sd`) :
  `sd-buzz` (buzzer : « Prendre la main », `sdBuzz` ; personne en 2×durée → la main
  alterne) → `sd-faceoff` (l'équipe qui a buzzé répond ; faux → l'autre équipe tente ;
  les deux faux → buzzer rouvert ; bonne réponse = la main) →
  `sd-play` (l'équipe répond chacun son tour, `sdNextMember` ; absent du tableau ou temps
  écoulé = croix ; « déjà au tableau » = pas de croix) → 3 croix → `sd-steal` (l'autre
  équipe a UNE réponse pour voler la banque) → `sd-reveal` (tableau révélé, points ×
  `mult` : ×2 et ×3 sur les deux dernières manches) → manche suivante ou `over`.
- Points d'équipe dans `room.sd.scores` (envoyés en `teamScores` au `gameOver`) ;
  `player.score` = contribution individuelle. Matching : correspondance exacte d'abord
  (`sdMatch`), puis tolérance aux fautes (sinon « Mère Noël » = « Père Noël »).
- Le serveur envoie l'état complet à chaque changement (`sondage`, via `sdPublic` qui
  ne révèle jamais les réponses cachées) ; le client redessine tout. Reconnexion,
  pause (chrono = `roundEndsAt`), chat d'équipe et départ d'un joueur (`sdOnLeave`)
  sont gérés.

## Comptes joueurs & statistiques (`db.js`)

- **Connexion facultative** : on peut toujours jouer en invité (rien n'est enregistré).
  Compte = pseudo (unique, insensible à la casse) + **code à 6 chiffres**, haché
  (scrypt + sel). Routes `/auth/register|login|logout|me` (hors `/api`, qui est réservé à
  l'admin). Session = jeton aléatoire en cookie HttpOnly `rafale_session` (1 an), lu aussi
  par Socket.IO (`io.use` → `socket.data.user`). Limite : 5 codes faux par pseudo ou 20 par
  IP → 10 min de blocage. Le site est en HTTP : d'où un code propre à Rafale, pas un vrai
  mot de passe. Connecté → on joue sous le pseudo du compte ; un invité ne peut pas
  prendre le pseudo d'un compte (`resolveName`).
- **Enregistrement** (`saveStats` dans server.js, à la fin d'une partie seulement — une
  partie abandonnée ne compte pas) : `games`, `game_players` (rang, victoire, série,
  premiers, sondage, survivant, MVP) et `answers` (une ligne par question vue : thème,
  trouvée, temps, premier). Compteurs en cours de partie dans `player.st`.
- **Règles** : victoire = 1er (ou 1re équipe) **avec 3 joueurs minimum** (invités compris)
  ; podium et taux de victoire aussi sur les parties à 3+. Rivalités (bête noire / victime
  favorite) entre joueurs connectés seulement.
- **Lecture** : `getProfile` / `getLeaderboard` / `badgesFor` (13 badges, calculés à la
  volée) → `/stats/joueur/:nom`, `/stats/classement`, page `/profil` (`?nom=…`,
  `?vue=classement`). Tests : `DATA_DIR` (env) pour une base jetable.

## Images : cache local (`cache-images.js`) — à lancer après tout ajout d'images

Les `visual` en `https://…` restent tels quels dans les JSON, mais le serveur envoie aux
joueurs la **copie locale** si elle existe (`localVisual` dans server.js, qui relit tout
seul `public/img/cache/index.json`). Plus rapide, et plus d'image cassée quand un wiki
change. Le cache est dans le volume `public/img` et **exclu de git** (dépôt public,
images sous droits).
- Lancer : `docker compose exec -T rafale node cache-images.js` (sur le réseau HomeSRV :
  ajouter `-e NODE_TLS_REJECT_UNAUTHORIZED=0`). Idempotent ; `--check` revérifie les
  liens d'origine, `--prune` supprime les fichiers plus utilisés. Il liste les liens
  morts à remplacer dans /admin. Pas de redémarrage nécessaire.
- Wikimedia limite fort (HTTP 429) : une requête toutes les 3 s vers ce site (`GAP`),
  pause globale du site sur un refus, puis « seconde chance » automatique après 1 min
  pour les refus temporaires. Erreur de certificat → arrêt immédiat + commande à lancer.
- En environnement avec proxy HTTP (cloud) : `NODE_USE_ENV_PROXY=1`.

## Images de personnages (`fetch-images.js`)

Récupère l'image principale de personnages via l'API MediaWiki de wikis Fandom et
**ajoute** les questions dans les JSON (idempotent ; le manifeste `M` liste les entrées).
Lancer : `docker compose exec -T -e NODE_TLS_REJECT_UNAUTHORIZED=0 rafale node fetch-images.js`.
Le `NODE_TLS_REJECT_UNAUTHORIZED=0` est nécessaire sur ce réseau (proxy qui inspecte le
TLS → sinon `SELF_SIGNED_CERT_IN_CHAIN`). Les images LoL sont des URL Riot en dur (hors
script). Les images sont des liens externes « live » (peuvent casser si un wiki change).

## Communication temps réel (Socket.IO)

- Une **room** = `{ code (4 car.), hostId, state, players: Map, settings, deck, … }`.
  États : `lobby → countdown → question → reveal → … → over`.
- **Reconnexion** : chaque navigateur a un identifiant permanent (`localStorage`, clé
  `rafale_pid`) et mémorise le dernier salon (`rafale_room`). Côté serveur, `players`
  reste une Map indexée par `socket.id`, mais chaque joueur porte son `pid`. À la
  déconnexion, le joueur est seulement marqué absent (`connected: false`, affiché 💤)
  et gardé `RECO_DELAI` (5 min, env `RECO_DELAI_MS` pour les tests). À la reconnexion
  (`rejoinRoom` automatique, ou `joinRoom` avec le même pid), son entrée est déplacée
  sous le nouveau `socket.id` (`rekeyPlayer`) et `sendCurrentState` le remet dans
  l'état de la partie (décompte, question, reveal ou podium). Le créateur du salon
  (`ownerPid`) récupère le rôle d'hôte à son retour. Un 2e onglet du même navigateur
  est un nouveau joueur sans pid. La room est supprimée quand plus aucun joueur n'y
  reste (après expiration des absents). Le pseudo est mémorisé dans `rafale_pseudo`.
- **Pause** (hôte uniquement, bouton ⏸ dans l'en-tête de jeu) : `togglePause` fige
  décompte, question ou reveal. Tous les minuteurs de jeu passent par `setTimer`, qui
  retient leur échéance ; `pauseRoom` les suspend, `resumeRoom` les relance avec le
  temps restant et décale `roundStart` / `roundEndsAt` / `countdownEndsAt`. Réponses
  refusées pendant la pause. Ne jamais créer de minuteur de jeu avec un `setTimeout`
  direct, sinon la pause ne le figera pas.
- **Quitter / Arrêter** : bouton 🚪 (tous, en partie et au salon) → `leaveRoom` : départ
  immédiat (pas de délai de reconnexion), passage de main si c'était l'hôte, tour suivant
  au Grand Sondage (`sdOnLeave`), salon supprimé s'il est vide ; le client oublie le salon
  (`rafale_room`) puis recharge. Bouton ⏹ Arrêter (hôte, en partie) → `backToLobby` :
  tout le monde revient au salon, partie non enregistrée dans les stats.
- **Mode équipe** : `settings.teams = { on, count (2-4), rule }`, réglé par l'hôte dans
  le salon. Chaque joueur porte `team` (index) ; il choisit son équipe (`chooseTeam`),
  l'hôte peut mélanger (`shuffleTeams`), et `fillTeams` place les sans-équipe (activation,
  lancement, arrivée en cours de partie). Règles : `equipe` = seul le 1er de chaque
  équipe marque, barème par rang appliqué aux équipes (`computePoints` → `pointsFor`),
  la question s'arrête quand toutes les équipes ont trouvé (`everyoneFound`) ; `somme`
  = barème solo, l'équipe additionne. Score d'équipe = somme des scores des membres
  (calculé côté client dans `groupTeams`) ; victoire quand une équipe atteint la cible.
  Pendant une question, le chat devient un chat d'équipe. Emoji/couleurs : `TEAMS` dans
  index.html. Noms : `settings.teams.names` (défaut `TEAM_NAMES` : Rennes, Lutins,
  Flocons, Étoiles), renommables dans le salon via `renameTeam` par l'hôte ou un membre
  de l'équipe (20 car. max, vide = nom par défaut). Toujours échapper ces noms à
  l'affichage (`teamLabel`) : ils sont saisis par les joueurs.
  Icônes : `settings.teams.icons`, choisies par l'hôte seul (`setTeamIcon`) dans la
  palette `TEAM_ICONS` (même liste dans server.js et index.html — les garder
  synchronisées) ; une icône déjà prise par une autre équipe est refusée.
- Events client→serveur : `createRoom`, `joinRoom`, `rejoinRoom`, `togglePause`, `chooseTeam`, `renameTeam`, `setTeamIcon`, `setRoster`, `shuffleTeams`, `sdBuzz`, `watchRoom`, `updateSettings` (hôte),
  `startGame` (hôte), `answer`, `chat`, `backToLobby` (hôte, aussi « Arrêter »), `leaveRoom`.
- Events serveur→client : `themes`, `lobby`, `gameStart`, `countdown`, `paused`, `round`, `sondage`,
  `hint`, `found`, `wrong`, `guesses`, `reveal`, `gameOver`, `chat`.

## Skin visuel (Noël / classique)

Partagé par les 3 pages (jeu, `/admin`, `/preview`) via `public/skin.css` et
`public/skin.js`, chargés dans le `<head>` de chacune. Deux habillages : `noel` (défaut :
couleurs sapin/rouge, guirlande, neige) et `classique` (l'ancien look violet, resté dans
le `:root` de chaque page). `skin.js` pose `html[data-skin]` avant le rendu et ajoute
guirlande, neige et bouton de bascule (bas à droite, masqué pendant les questions via
`body.in-game`). Choix mémorisé par navigateur (`localStorage`, clé `rafale_skin`),
commun aux 3 pages. Pour revenir au classique par défaut après les fêtes :
`SKIN_DEFAUT = 'classique'` dans `public/skin.js`, puis rebuild.

## Sons (`public/sons.js`) — module autonome, en test

Sons synthétisés par le navigateur (Web Audio : aucun fichier audio, aucun droit). Le
module ne fait qu'**écouter** les événements Socket.IO déjà émis (`countdown`, `round`,
`found`, `wrong`, `reveal`, `gameOver`, `paused`, `sondage`) via les globales `socket` et
`state` de index.html ; il ne modifie pas le jeu.
- **Couper pour tous** : `SONS_ACTIFS = false` en haut de `sons.js`.
- **Retirer** : supprimer la ligne `<script src="/sons.js">` en bas d'index.html et le
  fichier. Rien d'autre n'en dépend (vérifié : le jeu tourne sans).
- Bouton 🔊/🔇 par joueur (bas-gauche hors partie, dans l'en-tête en partie), mémorisé
  dans `localStorage` (`rafale_son`). `RafaleSons.journal` liste les derniers sons
  (tests / console). Ne jamais faire dépendre le jeu de ce module.

## API admin (`/api/*`)

Protégée par `ADMIN_PASSWORD` (env, défaut `rafale`). `POST /api/login` puis header
`x-admin-key` sur les autres routes. CRUD des thèmes/questions + `POST /api/upload`
(images, max 6 Mo). Toute écriture réécrit le fichier JSON du thème sur disque.

## Barème des points (`computePoints` dans server.js)

- **≥ 3 joueurs** : 1er = 10 pts, dernier = 1 pt (dégressif linéaire par rang).
- **2 joueurs** : 1er = 10 pts, 2e = 1–5 pts selon rapidité.
- **Solo** : 1–10 pts selon rapidité.
- **Équipes, règle « le plus rapide »** : même barème, mais entre équipes (n = nombre
  d'équipes présentes) ; les coéquipiers suivants marquent 0.

## Règles solo (Rafale + « Chacun pour soi »)

Bloc « Règles » du salon, ignoré en équipes et au Grand Sondage (`soloRules`, `endMode`).
- **Fin de partie** `settings.end` : `score` (cible `target`, défaut) · `questions`
  (`nbQuestions` 10/20/30, compteur `room.qIndex`) · `vies` = mort subite (`lives` 1/3/5 ;
  une question non trouvée = une vie en moins dans `endRound` ; à 0 → `out`, spectateur,
  exclu du barème et de `everyoneFound` ; fin quand il reste ≤ 1 survivant, ou 0 en solo
  à un joueur ; podium via `rankedPlayers` : survivants puis éliminés les plus tardifs).
- **Options cumulables** : `turbo` (1 question sur 5 compte double, `room.turbo`,
  bannière côté client) · `serie` (+2 dès 3 bonnes réponses d'affilée, `player.streak`
  remis à 0 à la première question ratée).

## Conventions

- Commentaires et UI en **français**. Garder ce ton.
- Pas d'étape de build : éditer directement `server.js` / les fichiers de `public/`.
- Après modif de `server.js`, `package.json` ou du HTML → rebuild
  (`docker compose up -d --build`). Après modif d'un JSON de thème → `restart` suffit.
