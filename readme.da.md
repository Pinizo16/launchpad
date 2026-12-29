# Launchpad

[English](README.md)

## Hvad det er
Et personligt startdashboard til flere brugere: genveje, fanegrupper, Google Drev-filer, AI-chat, nyheder, lommeregner, ur og planlægger i én webapp.

## Sådan virker det
Du logger ind med Google. Brugerfladen i browseren taler med en Rust-server, som gemmer data i PostgreSQL, forbinder til Google Drev og sender chats videre til de AI-udbydere, du konfigurerer.

## Sprog
- App: JavaScript, HTML, CSS (uden framework)
- Server: Rust (axum, sqlx)
- Database: SQL (PostgreSQL)
- Websted: Astro
- Brugerflade: engelsk og spansk
