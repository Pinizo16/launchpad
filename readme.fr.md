# Launchpad

[English](README.md)

## Présentation
Un tableau de bord d’accueil personnel et multi-utilisateur : raccourcis, groupes d’onglets, fichiers Google Drive, chat IA, actualités, calculatrice, horloge et planificateur dans une seule application web.

## Fonctionnement
Vous vous connectez avec Google. L’interface du navigateur communique avec un serveur Rust, qui enregistre les données dans PostgreSQL, se connecte à Google Drive et transmet les conversations aux fournisseurs d’IA que vous configurez.

## Langages et langues
- Application : JavaScript, HTML, CSS (sans framework)
- Serveur : Rust (axum, sqlx)
- Base de données : SQL (PostgreSQL)
- Site web : Astro
- Interface : anglais et espagnol
