# paris·ciné

Le programme de tous les cinémas de Paris et de la proche banlieue, dans une interface minimaliste.
Inspiré de [paris-cine.info](https://paris-cine.info).

## Démarrage

```bash
npm run scrape        # récupère 7 jours de séances (~140 cinémas) → public/data/programme.json
npm start             # http://localhost:3000
```

`npm run scrape:quick` limite la récupération à Paris intra-muros sur 2 jours, pour tester.
Options : `node scraper/scrape.js --days 3 --paris-only`.

Aucune dépendance npm : il faut seulement Node ≥ 20.

## Fonctionnalités

- **Vues** : par film (avec toutes les séances par cinéma), par cinéma, ou **carte**.
- **Carte** : séances dans un rayon de 500 m à 10 km autour d'un point. Le point peut être votre position (géolocalisation du navigateur), une adresse (avec autocomplétion) ou un clic sur la carte. Le marqueur se déplace par glisser-déposer. Les cinémas sont triés par distance. Une fois le point défini, l'option « À moins de X de… » apparaît aussi dans le filtre de zone des autres vues.
- **Onglets** : tous les films, nouveautés (sorties depuis moins de 5 semaines), classiques (plus de 2 ans) et rétrospectives (réalisateurs ayant au moins 2 classiques à l'affiche).
- **Filtres** (comme paris-cine.info) : jour ou semaine entière, heures, VO/VF, lieu (arrondissement, ville, rayon autour d'un point), cinémas (choix multiple), cartes illimitées, langue originale, genres, format (IMAX, 4DX, Dolby…). Les filtres peuvent se combiner.
- **Notes** en colonnes : IMDb, Allociné presse et spectateurs, SensCritique, Letterboxd, Metacritic, Rotten Tomatoes. Un clic sur l'en-tête d'une colonne trie par cette note.
- **Tri** : nombre de cinémas, chacune des notes, date de sortie, année, titre.
- **Recherche** sur le titre, le titre original, le réalisateur, les acteurs et le cinéma (touche `/`).
- L'URL est partageable (`#d=…&tab=…&view=…&q=…`). Elle ne contient jamais la position.

## Préférences (sans compte)

Le pictogramme en haut à droite ouvre les préférences :
- **films masqués par acteur ou réalisateur**, avec autocomplétion sur tous les noms du programme ;
- **enseignes masquées** : UGC, Pathé (et ex-Gaumont), MK2, CGR, Mégarama, Dulac Cinémas ([public/chains.js](public/chains.js)) ;
- **transfert** : export en fichier `.json` ou en code à copier-coller (`PC1:…`), puis import dans un autre navigateur ou un autre ordinateur.

Tout est stocké dans le `localStorage` du navigateur (clés `pc.*`) : préférences, favoris, cartes, position et rayon. Rien n'est envoyé à un serveur, et « Tout effacer » supprime tout.

Le filtre « Lieu » propose aussi un bloc « Autour de… » : on y choisit un point (sa position ou une adresse) et une distance, de 500 m à 10 km.

Seuls appels externes depuis le navigateur : le fond de carte OpenStreetMap, Leaflet (unpkg) et, quand vous saisissez une adresse, l'API Adresse de l'IGN (le texte saisi lui est transmis).

## Compte synchronisé (facultatif)

Dans **Réglages → Compte → Stockage des préférences**, chacun choisit :
- **Dans ce navigateur** (par défaut) : rien ne quitte le navigateur ;
- **Compte synchronisé** : sans e-mail ni mot de passe, une **clé secrète** de 8 caractères (`XXXX-XXXX` ; les anciennes, de 26, restent valables) donne accès aux préférences sur tous les navigateurs et appareils : profils, favoris, films vus, masquages, notes, boutons affichés, cartes, position…
  - une ancienne clé de 26 caractères peut obtenir une clé courte (Réglages → Compte) : elle renvoie au même compte (`al:<empreinte>` dans KV), sans déplacer les données ni changer le lien d’amis, et l’ancienne reste valable ;
  - *Créer un compte* génère la clé ; on l'ajoute sur un autre appareil en la saisissant ou en ouvrant le lien `#sync=…` ;
  - la version la plus récente l'emporte, et chaque modification est envoyée quelques secondes plus tard ;
  - *Quitter sur ce navigateur* ou *Supprimer le compte* (suppression en ligne, pour tous les appareils).

### Profils

Avec un compte, **Réglages → Compte → Profils** permet de créer jusqu'à 6 profils, chacun avec son nom et sa couleur (noir, gris moyen, rouge, bleu, orange, vert, ou une couleur libre, foncée au besoin pour que le texte blanc reste lisible), appliquée aux boutons noirs de l'interface.
- Propres à chaque profil : favoris (films et cinémas), alertes, filtres, réglages d'affichage et masquages. Communs : films vus. En haut d'Affichage et de Masquages, on choisit le profil à régler, ou tous.
- Sur mobile, on glisse sur le côté d'un profil à l'autre, puis à la carte, en boucle ; sur ordinateur, onglets en haut de la colonne des filtres.
- Stockage : `pc.profiles`, et des clés préfixées (`pc.p02.favMovies`…) pour les profils autres que le 01. Le profil affiché est propre à chaque appareil (`pcsync.profile`).
- Dans la liste, le chiffre dans le signet est le nombre d’amis qui ont aussi le film en favori ; leurs noms sont dans la fiche du film, ligne « Intéressés ».
- Alertes : la cloche sous le signet suit un film qui n’est pas à l’affiche. Dès qu’il a une séance, il passe en tête de liste sur fond noir. Le bouton « Alertes » de la barre du haut n’apparaît que s’il y en a au moins une ; Réglages → Affichage les désactive.
- Notifications (facultatif, par appareil) : chaque matin à 9 h, le Worker compare les alertes des appareils abonnés à `data/playing.json` (écrit à la publication) et annonce les arrivées ([worker/src/push.js](worker/src/push.js), [public/sw.js](public/sw.js)). Sur iPhone, l’app doit être sur l’écran d’accueil (iOS 16.4+). Nécessite le secret `VAPID_JWK` sur le Worker ; sans lui, rien n’est proposé.
- « Équipe », dans la fiche d’un film, liste toute l’équipe (page casting d’Allociné, lue à la demande par le Worker). Toucher un nom lance la recherche de tous ses films, à l’affiche ou non.
- Amis : on choisit le profil à partager ; ses favoris, ses alertes et les films vus sont visibles, chacun dans son onglet. Le lien, à envoyer ou à faire scanner en QR code, est le code de partage du compte (8 caractères, 16 pour les anciens) suivi de 2 caractères (chiffres ou lettres) tirés au hasard pour le profil ; un lien sans eux désigne le profil 01. Seuls les profils partagés sont publiés, mais 2 caractères ne font que 961 combinaisons : une personne qui a un lien pourrait retrouver un autre profil **partagé** en les essayant toutes.

Stockage : un **Cloudflare Worker + KV** ([worker/](worker/)), qui garde un document JSON par clé. La clé n'est jamais stockée en clair : l'entrée porte son empreinte SHA-256. Le worker n'accepte que les requêtes du site.
- Adresse : `https://paris-cine-sync.cine-infos.workers.dev`, configurée dans [public/config.js](public/config.js).
- Déploiement : automatique par [.github/workflows/worker.yml](.github/workflows/worker.yml) à chaque modification de `worker/`. Il utilise les secrets GitHub `CLOUDFLARE_API_TOKEN` (permissions : Workers Scripts Edit, Workers KV Storage Edit, Account Settings Read, User Details Read, Memberships Read) et `CLOUDFLARE_ACCOUNT_ID`.

## Données

Le scraper ([scraper/scrape.js](scraper/scrape.js)) interroge Allociné :

| Donnée | Source |
| --- | --- |
| Résolution des villes de banlieue | `/_/localization_city/{nom}` (JSON) |
| Liste des cinémas d'une ville | `/salle/cinema/ville-{id}/?page=N` (HTML) |
| Séances d'un cinéma pour un jour | `/_/showtimes/theater-{id}/d-{YYYY-MM-DD}/p-{N}/` (JSON) |
| Séances complémentaires des salles indépendantes | [Programmation des cinémas indépendants](https://www.data.gouv.fr/datasets/programmation-des-cinemas-independants/) du SCARE (Licence Ouverte v2, données des caisses des salles), API Data Fair de `datacinesindes.fr` ([scraper/scare.js](scraper/scare.js)). Une séance est ajoutée quand Allociné n'a pas la même (même film, même salle, à 15 min près). Pour l'instant, seulement pour les salles et les films déjà connus d'Allociné. Pour comparer un `programme.json` existant : `node scraper/scare.js --verbose` |
| Coordonnées GPS des cinémas | Géoplateforme IGN `data.geopf.fr/geocodage/search/csv`, en une requête groupée, avec un cache dans `scraper/geo-cache.json` |
| Note SensCritique | Wikidata (Allociné → SensCritique), sinon sitemap SensCritique + vérification sur la page du film (année, réalisateur) |
| Note IMDb | Jeux de données officiels IMDb (`title.ratings`, `title.basics`) ; identifiant via Wikidata ou titre + année + durée |
| Note Letterboxd | Redirection `letterboxd.com/imdb/<id>/` puis métadonnées de la page |
| Rotten Tomatoes / Metacritic | Wikidata, sinon adresse déduite du titre original et vérifiée (année, réalisateur) |
| Distribution complète (au-delà des 3 acteurs principaux d'Allociné) | Wikidata (P161), en requêtes groupées, avec un cache dans `.cache/cast.json` ; sert à la recherche et au masquage |

Les correspondances et les notes sont mises en cache dans `.cache/` (conservé d'une nuit à l'autre par GitHub Actions). Les notes sont rafraîchies tous les 2 jours pour les films récents, tous les 10 jours pour les autres.
Seules des pages autorisées par les `robots.txt` des sites sont consultées, à raison d'une requête par seconde et par site.
Pour récupérer les notes seules sur un `programme.json` existant : `npm run notes`.

Zones couvertes ([scraper/config.js](scraper/config.js)) : Paris et **toutes les communes des Hauts-de-Seine, de Seine-Saint-Denis et du Val-de-Marne**. La liste officielle des communes vient de geo.api.gouv.fr. Chaque commune est associée à sa ville Allociné ; cette correspondance est mise en cache, et la liste des cinémas de chaque ville est rafraîchie chaque semaine. On peut ajouter d'autres départements ou des villes isolées (`EXTRA_CITIES`).
Pour tester uniquement la découverte des cinémas : `node scraper/scrape.js --zones-only`.
Le scraper est volontairement lent (2 requêtes en parallèle, au moins 400 ms entre deux requêtes), et il se met en pause s'il reçoit une réponse 429. Un scraping complet sur 7 jours envoie environ 1 600 requêtes à Allociné et dure 30 à 40 minutes, car Allociné limite le débit.

Format de `programme.json` : `{ generatedAt, dates, theaters, movies, showtimes }`. Les cinémas portent leurs coordonnées `lat` et `lon`.
Pour géocoder seul un `programme.json` existant : `node scraper/geocode.js`.

Cartes ([public/cards.js](public/cards.js)) : UGC Illimité (UGC et MK2), CinéPass Pathé et cartes 5 places UGC et MK2 sont déduits de l'enseigne. La carte CIP repose sur la liste officielle des 32 salles adhérentes. La liste des salles acceptant les Cinéchèques est rechargée chaque nuit depuis la carte de [cinecheque.fr](https://www.cinecheque.fr/liste-des-cinemas/), qui donne directement l'identifiant Allociné de chaque salle. On peut y ajouter des salles partenaires.
Chaque séance est un tableau compact : `[movieId, theaterId, "YYYY-MM-DDTHH:MM", "VO"|"VF", format]`.

Ces données appartiennent à Allociné et aux cinémas. Ce projet est destiné à un usage personnel. Avant toute mise en ligne publique, vérifiez les conditions d'utilisation d'Allociné.

## Fond de carte

Le fond de carte vient d'[OpenFreeMap](https://openfreemap.org) (tuiles OpenStreetMap vectorielles, gratuites, sans clé, utilisables sur un site public).
MapLibre l'affiche, Leaflet gère les marqueurs et le cercle. Le style utilisé est `positron`, avec les libellés forcés en français.
Les bibliothèques ne sont chargées qu'à l'ouverture de la vue Carte.

## Hébergement (GitHub Pages)

Le workflow [.github/workflows/deploy.yml](.github/workflows/deploy.yml) récupère les séances puis publie `public/` sur GitHub Pages :
- chaque nuit (3 h 30 UTC), plus le lundi soir et le mardi après-midi (lancés à l'heure par le Worker Cloudflare avec le secret GitHub `DISPATCH_TOKEN` ; les crons de GitHub servent de secours et s'arrêtent si le passage a déjà eu lieu), quand les salles publient la semaine qui commence le mercredi ;
- à chaque push sur `main` ;
- à la demande (onglet Actions → « Run workflow »).

Les données scrapées ne sont pas versionnées : elles ne vivent que dans l'artefact déployé.
Si le scraping récupère trop peu de séances (moins de 50 par jour en moyenne, réglable avec `MIN_SHOWTIMES`), le job échoue et le site garde la version précédente.

Mise en route, une seule fois : créer le dépôt, pousser `main`, puis **Settings → Pages → Source : GitHub Actions**.
Le site est ensuite servi à `https://<identifiant>.github.io/<dépôt>/`.

GitHub suspend les workflows planifiés d'un dépôt sans activité pendant 60 jours. Il suffit de les réactiver dans l'onglet Actions.
