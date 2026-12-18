# La Boutique à Dadou

Application de suivi des achats et reventes : inventaire, gestion des lots et des quantités, suivi des ventes, tableau de bord et exports comptables.

Ce dépôt contient le code source du logiciel. Les données personnelles, sauvegardes et secrets de configuration sont exclus.

## Mise à jour de la base PostgreSQL

Exécuter `sql/001_sale_listings.sql` avec le rôle propriétaire du schéma `dadou` avant de déployer la version qui ajoute les annonces. La migration ajoute les tables, le lien avec les ventes existantes et les accès nécessaires au rôle applicatif `dadou_web`.

Exécuter ensuite `sql/002_optional_listing_platform.sql` pour permettre la saisie de la plateforme au moment de la vente.

La migration `sql/003_import_legacy_publications.sql` reprend les annonces publiées avant le 17 décembre 2026 à partir des articles encore disponibles.

La migration `sql/004_sale_groups.sql` permet d’enregistrer plusieurs annonces dans une même transaction.

La migration `sql/005_telegram_inventory.sql` ajoute le code-barres des articles et les brouillons Telegram.
Appliquez-la avant de déployer le code qui l’utilise.

La migration `sql/006_telegram_photo_queue.sql` ajoute la file de reprise des photos Telegram.
Appliquez-la avant le déploiement.

La migration `sql/007_telegram_photo_albums.sql` ajoute la prise en charge des albums Telegram.
Appliquez-la avant le déploiement.

La migration `sql/008_listing_queue.sql` permet d’afficher les nouveaux articles unitaires
dans **Articles à mettre en vente**. Les articles et annonces existants gardent leur flux actuel.

La migration `sql/009_telegram_queue_retries.sql` planifie les reprises après une coupure temporaire.
Elle utilise la valeur `dadou_telegram_retry_secret` dans Supabase Vault, identique à
`DADOU_TELEGRAM_RETRY_SECRET` dans Vercel. Le contrôle a lieu toutes les deux minutes. Il appelle
la boutique uniquement si la première photo ou le premier album peut être traité ou notifié.

## Ajouter un article avec Telegram

Créez un bot dédié avec `@BotFather`. Configurez les variables suivantes dans l’environnement de production de Vercel.

| Variable | Valeur |
| --- | --- |
| `DADOU_TELEGRAM_BOT_TOKEN` | Jeton du bot donné par BotFather, enregistré comme secret. |
| `DADOU_TELEGRAM_USER_ID` | Identifiant numérique du compte Telegram autorisé. |
| `DADOU_TELEGRAM_WEBHOOK_SECRET` | Secret aléatoire de 32 caractères minimum utilisant lettres, chiffres, tirets ou underscores. |
| `DADOU_CLOUDFLARE_ACCOUNT_ID` | Identifiant du compte Cloudflare sur l’offre Workers Free. |
| `DADOU_CLOUDFLARE_AI_TOKEN` | Jeton Workers AI de ce compte, enregistré comme secret. |
| `CRON_SECRET` | Secret Vercel protégeant la relance quotidienne. |
| `DADOU_TELEGRAM_RETRY_SECRET` | Secret partagé avec Supabase Vault pour les relances après interruption. |
| `DADOU_PUBLIC_URL` | Origine HTTPS publique de la boutique. Facultative lorsque Vercel fournit `VERCEL_PROJECT_PRODUCTION_URL`. |

Dans Cloudflare, sélectionnez **Workers AI → Use REST API** pour créer le jeton et copier l’identifiant du compte.
Utilisez un compte sur l’offre Workers Free sans activer Workers Paid. La limite quotidienne bloque alors
les requêtes supplémentaires. La boutique utilise Gemma 4 via l’API Workers AI et ne bascule vers aucun service payant.

Pour retrouver l’identifiant Telegram avant l’activation, envoyez `/start` au bot dédié, puis consultez
`message.from.id` dans le résultat de la méthode Bot API `getUpdates`. Gardez le jeton du bot dans votre environnement privé.

Après le déploiement des variables, ouvrez **Telegram → Activer le bot** dans la boutique.
Envoyez une photo ou un album de trois vues maximum du même article au bot en privé, avec la légende
`Achat 18 €`. Le prix de revente est facultatif. Pour un album, touchez **Analyser l’album** une fois l’envoi terminé.
Après validation, l’achat est enregistré à la date d’envoi de la photo,
heure de Paris.
Dans **Articles à mettre en vente**, choisissez la fiche, puis renseignez le prix affiché et la date
de mise en ligne pour enregistrer l’annonce.

La boutique télécharge une seule version JPEG compressée par photo, limitée à 500 Ko. Elle regroupe les vues
dans une requête Cloudflare Workers AI avec `store: false` et garde uniquement les données textuelles
du brouillon. Si le quota est épuisé, la file conserve seulement la référence de la photo dans Telegram,
les prix et la date. La relance quotidienne Vercel démarre après minuit UTC avec le quota renouvelé.
Le bot présente une fiche à la fois et passe à la suivante après validation ou annulation. La commande
`/reprendre` affiche le brouillon ouvert ou relance l’analyse si elle peut reprendre.
Voir la [politique de traitement des données de Workers AI](https://developers.cloudflare.com/workers-ai/platform/data-usage/).

La lecture directe des codes-barres réutilise les images reçues. Pour compléter un brouillon, envoyez
un gros plan avec la légende `Code-barres` ou saisissez son numéro. Les autres informations validées
sur l’article, dont le fabricant, l’année, l’édition et ses particularités, sont conservées dans les notes.

Dans **Inventaire → Scanner**, la caméra lit le code sur le téléphone. La recherche envoie uniquement
le code lu. Le lecteur embarqué provient de [ZXing Browser 0.1.5](https://www.npmjs.com/package/@zxing/browser/v/0.1.5).
