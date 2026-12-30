# Launchpad

[English](README.md)

## Hva det er
Et personlig startpanel for flere brukere: snarveier, fanegrupper, Google Disk-filer, KI-chat, nyheter, kalkulator, klokke og planlegger i én nettapp.

## Slik fungerer det
Du logger inn med Google. Grensesnittet i nettleseren snakker med en Rust-server, som lagrer data i PostgreSQL, kobler til Google Disk og sender samtaler videre til KI-leverandørene du setter opp.

## Språk
- App: JavaScript, HTML, CSS (uten rammeverk)
- Server: Rust (axum, sqlx)
- Database: SQL (PostgreSQL)
- Nettsted: Astro
- Grensesnitt: engelsk og spansk
