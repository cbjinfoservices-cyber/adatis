# Package Compose Linux

Ce package contient le code nécessaire à la construction des quatre images
`asp-postgres`, `asp-api`, `asp-web` et `asp-gateway`, les migrations SQL et
la configuration du proxy. Il ne contient ni images préconstruites ni secrets.
Les images doivent être construites et publiées sur Nexus avant l'installation.

**Le package doit être signé et vérifié avant utilisation en production.**
Sa somme SHA-256 seule ne prouve pas son origine. Après signature par votre
équipe, vérifier la signature avec la clé publique de confiance avant extraction :

```sh
cosign verify-blob --key cosign.pub --bundle asp-compose-1.0.1.tar.gz.sigstore.json asp-compose-1.0.1.tar.gz
```

## Prérequis

- Linux avec Docker Engine, Docker Compose, OpenSSL et `sha256sum`.
- Images déjà publiées sur Nexus, avec le même tag, et registre joignable par
  Docker. Configurer la confiance TLS du registre et, si nécessaire, exécuter
  `sudo docker login <hôte:port>` avant l'installation.
- Reverse proxy HTTPS sur le même serveur, avec certificat valide, qui
  redirige HTTP vers HTTPS et transmet vers `127.0.0.1:8080`. Il doit remplacer
  les en-têtes `Host`, `X-Forwarded-Proto` et `X-Forwarded-For` fournis par
  le client ; `X-Forwarded-Proto` doit valoir `https`.
- Application OAuth Ascender configurée avec l'URL de retour
  `https://<domaine-du-portail>/api/auth/callback`.
- Accès depuis l'API vers Ascender et, si configuré, le serveur SMTP.

Sur Debian, vérifier que le moteur et non uniquement le client est installé :

```sh
sudo systemctl status docker --no-pager
sudo docker info
sudo docker compose version
```

Si `docker.service` est absent et que votre dépôt APT autorisé propose
`docker.io`, installer le moteur avec `sudo apt install docker.io`, puis
`sudo systemctl enable --now docker`. Utiliser le dépôt et la procédure
validés par votre organisation.

## Publication des images applicatives

Après vérification de la signature, extraire le package sur une machine Linux
autorisée à construire et publier les images sur Nexus :

```sh
tar -xzf asp-compose-1.0.1.tar.gz
cd asp-compose-1.0.1
nano config.env
docker login nexus.interne:5000
bash build-images.sh
```

Renseigner `NEXUS_REGISTRY` et `NEXUS_IMAGE_TAG` dans `config.env` et remplacer
l'adresse de `docker login` par l'hôte et le port de votre Nexus. Le script
vérifie les sommes des sources, construit les images et les publie. Il ne
demande pas de mot de passe ; utiliser l'authentification Docker habituelle.
Construire pour l'architecture Linux du serveur cible. Les images de base et
les dépôts de dépendances doivent être accessibles depuis la machine de
construction : le package ne permet pas une construction hors ligne.

## Installation

Après publication des images, sur le serveur cible, vérifier la signature et
extraire le package (ne pas extraire une seconde fois s'il l'a déjà été) :

```sh
tar -xzf asp-compose-1.0.1.tar.gz
cd asp-compose-1.0.1
nano config.env
sudo bash install.sh
```

Renseigner toutes les valeurs du `config.env` inclus dans le package : une ligne
`CLE=valeur`, sans guillemets. Le fichier est modifiable après extraction et
est donc exclu de `SHA256SUMS` ; vérifier ses valeurs avant l'installation.
Ne pas y inscrire de secret.

`AWX_BASE_URL` sert uniquement à initialiser le connecteur lors de la première
installation. `AWX_ALLOWED_ORIGINS` contient les origines HTTPS autorisées,
séparées par des virgules, par exemple
`https://ascender.intra,https://ascender-nouveau.intra:8443`. Elle doit
contenir l'origine initiale et toute future origine autorisée par
l'exploitation, sans chemin ni slash final.

L'installateur demande séparément le secret client OAuth, puis génère le mot de
passe PostgreSQL, la clé de chiffrement et une autorité TLS interne. La
configuration effective et les clés sont conservées sous `/etc/asp-portal`,
accessible uniquement à root ; elles ne sont pas incluses dans le package et
ne sont pas régénérées aux mises à jour.
Le registre est saisi sans `https://`, par exemple
`nexus.interne:5000/asp-selfservices` ; le tag doit correspondre aux images
publiées. Une fois la première installation effectuée, modifier les paramètres
dans `/etc/asp-portal/config.env`, et non dans celui du package.

Après initialisation, seul un administrateur peut changer l'URL dans la fiche
du connecteur Ascender. Cette fonction est réservée au déplacement de la
**même instance** : confirmer le changement déconnecte toutes les sessions ;
les utilisateurs devront se reconnecter. L'adresse doit appartenir à
`AWX_ALLOWED_ORIGINS`. L'exploitation peut modifier cette liste dans
`/etc/asp-portal/config.env` et relancer l'installateur avant le changement.
Ne pas utiliser ce mécanisme pour changer d'instance : les identifiants de jobs
et de modèles existants pourraient désigner d'autres objets.

Le certificat PostgreSQL est valide 825 jours. Le déploiement s'arrête s'il
expire dans moins de 30 jours : prévoir son renouvellement avant cette date
avec l'autorité conservée dans `/etc/asp-portal/pg-tls/ca.key`. Ne supprimez
pas cette autorité ni la clé de chiffrement ; sauvegardez-les avec la
configuration et la base dans un emplacement sécurisé.

La gateway écoute uniquement sur l'interface locale. PostgreSQL n'expose pas
de port sur l'hôte et refuse les connexions TCP sans TLS. L'API et les
migrations vérifient le certificat et le nom `postgres`.
La gateway voit l'adresse du reverse proxy pour la journalisation et la
limitation de débit ; les utilisateurs partagent donc cette limite.

## Mise à jour et exploitation

Vérifier et extraire le nouveau package, modifier si nécessaire
`NEXUS_IMAGE_TAG` dans `/etc/asp-portal/config.env`, puis relancer son
`install.sh`. Conserver cette configuration, le répertoire TLS et le volume
Docker : ne jamais utiliser `docker compose down -v` pour une mise à jour.
Effectuer une sauvegarde et tester sa restauration avant toute migration.
Lors de la première mise à jour vers cette version, ajouter
`AWX_ALLOWED_ORIGINS` dans la configuration effective. L'installateur demande
alors l'URL existante pour initialiser le connecteur et révoque les sessions.
Les images de la nouvelle version doivent avoir été publiées sur Nexus avant
de modifier `NEXUS_IMAGE_TAG`.

Pour surveiller :

```sh
sudo docker compose --env-file /etc/asp-portal/config.env -f compose.yml ps
sudo docker compose --env-file /etc/asp-portal/config.env -f compose.yml logs api
```

Pour les certificats Ascender ou SMTP signés par une PKI interne, placer le
certificat public de l'autorité au format PEM dans
`/etc/asp-portal/trusted-ca/ca.pem`, avec des droits de lecture pour l'API,
puis ajouter `NODE_EXTRA_CA_CERTS=/etc/asp-ca/ca.pem` dans
`/etc/asp-portal/config.env` et relancer l'installateur. Plusieurs autorités
peuvent être concaténées dans ce fichier. Ne jamais y déposer de clé privée.
