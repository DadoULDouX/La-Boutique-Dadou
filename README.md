# La Boutique à Dadou

Application de suivi des achats et reventes : inventaire, gestion des lots et des quantités, suivi des ventes, tableau de bord et exports comptables.

Ce dépôt contient le code source du logiciel. Les données personnelles, sauvegardes et secrets de configuration sont exclus.

## Mise à jour de la base PostgreSQL

Exécuter `sql/001_sale_listings.sql` avec le rôle propriétaire du schéma `dadou` avant de déployer la version qui ajoute les annonces. La migration ajoute les tables, le lien avec les ventes existantes et les accès nécessaires au rôle applicatif `dadou_web`.

Exécuter ensuite `sql/002_optional_listing_platform.sql` pour permettre la saisie de la plateforme au moment de la vente.

La migration `sql/003_import_legacy_publications.sql` reprend les annonces publiées avant le 17 décembre 2026 à partir des articles encore disponibles.

La migration `sql/004_sale_groups.sql` permet d’enregistrer plusieurs annonces dans une même transaction.
