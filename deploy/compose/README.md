# Déploiement Docker Compose (sans Kubernetes)

Pile : PostgreSQL, migrations SQL, API, SPA et un proxy `gateway` (`/api` → API,
le reste → SPA). Aucun `kubeconfig` n'est nécessaire, seulement Docker et l'accès
au registre Docker Nexus.

```sh
cd deploy/compose
cp env.example .env          # renseigner NEXUS_REGISTRY, NEXUS_IMAGE_TAG et DB_PASSWORD
docker login nexus.example.com:5000
docker compose up -d
```

`NEXUS_REGISTRY` est le nom du registre et son éventuel chemin, sans `https://`
ni slash final (ex. `nexus.example.com:5000/asp`). `NEXUS_IMAGE_TAG` est le tag
commun aux quatre images ; il vaut `local` si omis. Toutes les images doivent
avoir été publiées préalablement sur Nexus. Compose les récupère à chaque
démarrage ; il ne les construit pas. Le certificat du registre doit être
reconnu par Docker et, si nécessaire, les identifiants configurés par
`docker login` sur l'hôte du registre.

Exemple de construction et publication depuis la racine du dépôt, sur une
machine autorisée à publier dans Nexus :

```sh
REGISTRY=nexus.example.com:5000/asp
TAG=1.0.0
docker login nexus.example.com:5000
docker build -f deploy/package/postgres.Dockerfile -t "$REGISTRY/asp-postgres:$TAG" .
docker build -t "$REGISTRY/asp-api:$TAG" ./api
docker build -f Dockerfile -t "$REGISTRY/asp-web:$TAG" .
docker build -f deploy/compose/Dockerfile.gateway -t "$REGISTRY/asp-gateway:$TAG" .
docker push "$REGISTRY/asp-postgres:$TAG"
docker push "$REGISTRY/asp-api:$TAG"
docker push "$REGISTRY/asp-web:$TAG"
docker push "$REGISTRY/asp-gateway:$TAG"
```

Configurer ensuite `NEXUS_REGISTRY` et `NEXUS_IMAGE_TAG` avec ces mêmes valeurs
sur le serveur cible. Les fichiers `db/` et `deploy/compose/nginx.conf` restent
montés depuis le dépôt : ils doivent correspondre à la version des images.
Les images de base et les dépendances nécessaires aux builds doivent être
accessibles depuis la machine qui les construit.

Portail : http://localhost:8080 (`HTTP_PORT`). L'écoute est limitée à
`127.0.0.1` (`HTTP_BIND`).

Commandes utiles :

```sh
docker compose ps
docker compose logs -f api
docker compose exec postgres pg_dump -U asp asp_portal > backup.sql
docker compose down            # conserve la base (volume postgres-data)
docker compose down -v         # supprime aussi la base
```

Mise à jour : récupérer la version correspondante du dépôt, modifier le tag
dans `.env` puis lancer `docker compose up -d` ; seules les nouvelles migrations
sont appliquées.

## Limites par rapport à Kubernetes

L'image API tourne en `NODE_ENV=development` par défaut : HTTP autorisé et
portail ouvert tant que `AUTH_MODE=disabled`. Pour activer le SSO Ascender,
renseigner `AUTH_MODE=awx` et les variables `AWX_*` du `.env`.

Le mode `production` de l'API exige HTTPS, SSO, `TOKEN_ENCRYPTION_KEY` et une
connexion PostgreSQL en TLS ; ce Compose de développement ne fournit pas ce
TLS interne. Pour la production, voir le
[package Compose Linux](production/README.md) ou le déploiement Kubernetes
(`deploy/README.md`).
