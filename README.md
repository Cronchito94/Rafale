# RAFALE ⚡

Quiz de rapidité multijoueur temps réel, façon PopSauce, auto-hébergé sur HomeSRV.

Le premier qui trouve prend **10 points**, le dernier repart avec **1 point**, dégressif par rang entre les deux (à 5 joueurs : 10 / 8 / 6 / 3 / 1). À 2 joueurs, le second gagne 1 à 5 points selon sa rapidité. En solo, 1 à 10 points selon la rapidité. Fautes de frappe et accents tolérés.

## Déploiement sur HomeSRV (Docker)

```bash
# copier le dossier sur le serveur, puis :
cd rafale
docker compose up -d --build
```

Le jeu est dispo sur **http://192.168.1.80:8091** (LAN + WireGuard).

Sans Docker (test rapide) :

```bash
npm install
npm start
```

## Comment jouer

1. Un joueur crée un salon → un code à 4 lettres est généré
2. Les autres rejoignent avec le code
3. L'hôte choisit les thèmes, le temps par question (10–30 s), le score cible (300–1200) et les indices
4. Premier arrivé au score cible (défaut 100, réglable librement par pas de 50 ou saisie directe) = victoire 🏆

## Améliorations vs PopSauce

- **Jauge « en jeu » en direct** : on voit ce que rapportera la prochaine bonne réponse
- **Anti-répétition** : le paquet est mélangé et une question ne revient jamais dans la même partie
- **Matching intelligent** : accents, majuscules, ponctuation et 1–2 fautes de frappe tolérés
- **Indices** : à mi-temps, première lettre + longueur du mot (option)
- **Anti-triche** : les mauvaises tentatives ne sont visibles que par ceux qui ont déjà trouvé
- **Thèmes extensibles** : un fichier JSON = un thème

## Ajouter un thème

Créer `questions/mon-theme.json` :

```json
{
  "id": "mon-theme",
  "name": "Mon Thème",
  "emoji": "🔥",
  "questions": [
    {
      "q": "La question posée ?",
      "a": "Réponse affichée",
      "accept": ["variante 1", "variante 2"],
      "visual": "🇫🇷",
      "detail": "Petite anecdote affichée au reveal (optionnel)"
    }
  ]
}
```

- `accept` et `visual` et `detail` sont optionnels
- `visual` : un emoji (drapeau, objet…) affiché en grand — ou n'importe quel texte court
- Grâce au volume Docker, il suffit de `docker compose restart rafale` après modification

## Thèmes inclus

| Thème | Questions |
|---|---|
| 🎮 Jeux vidéo | 35 |
| ⚽ Foot & Sport | 35 |
| 🎬 Cinéma & Séries | 35 |
| 🌍 Drapeaux | 35 |
| 🏷️ Logos & Marques | 35 |
| 🗺️ Lieux & Monuments | 35 |

## Images dans les questions

Le champ `visual` accepte trois formats :

- un **emoji ou texte court** → affiché en grand (ex. drapeaux)
- une **URL** `https://…` → affichée comme image
- un chemin **`/img/mon-image.jpg`** → image locale déposée dans `public/img/`

Idéal pour des thèmes « De quel jeu ça vient ? » ou « Quel est ce lieu ? » : dépose tes captures dans `public/img/` et suis le modèle `questions/_modele-theme-images.txt`. Tu peux aussi générer des illustrations avec Stable Diffusion en local.
