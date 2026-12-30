# Marathon 27

Suivi de prépa marathon (4 avril 2027). Site statique + une fonction Vercel `api/sync.js` pour la synchro.

- `plan.json` : le plan (généré par `tools/make_plan.py` depuis `tools/plan.v1.json`).
- Test de date : `?date=2027-01-22`.
- Synchro : base Upstash Redis (Marketplace Vercel). La fonction lit `KV_REST_API_URL` / `KV_REST_API_TOKEN` (ou `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`), que Vercel injecte quand la base est connectée au projet. La progression est stockée sous le hash SHA-256 d'un code secret généré dans l'app (Plus > Synchro et sauvegarde).

## Tracer ma séance

- `trace.js` (écran), `trace-engine.js` (boucles, tracés habituels, GPX), `trace.css`, Leaflet 1.9.4 dans `vendor/leaflet`. Chargés seulement à l'ouverture.
- Services gratuits, pour un usage personnel : itinéraires routing.openstreetmap.de (1 requête/s au maximum, géré par une file), tuiles OpenStreetMap (jamais gardées hors ligne), grands axes via Overpass (une à quelques demandes par recherche), adresses via la Géoplateforme IGN (France).
- Un GPX de plusieurs `trk` dont le `type` est `boucle`, `boucle longue` ou `aller-retour` s'importe comme un ou plusieurs groupes de parcours préparés (nom du groupe dans `src`). L'app propose alors ceux à 5 % de la distance, sans réseau ; pour une séance fractionnée, l'aller-retour passe en tête ; pour une sortie longue, les boucles longues.
- « Finir en marchant » (coché par défaut) : la course s'arrête 210 m avant le départ, soit 2 à 3 min à pied, ou à la distance donnée par `<cmt>marche 380 m</cmt>` dans le `trk` importé. Distance, durée et GPX ne comptent que la course.
- Les tracés habituels et le dernier départ restent dans le `localStorage` du téléphone. Ne pas les mettre dans ce dépôt, qui est public.
