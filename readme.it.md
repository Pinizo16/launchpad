# Launchpad

[English](README.md)

## Che cos’è
Una dashboard iniziale personale e multiutente: scorciatoie, gruppi di schede, file di Google Drive, chat con IA, notizie, calcolatrice, orologio e agenda in un’unica app web.

## Come funziona
Accedi con Google. L’interfaccia nel browser comunica con un server Rust, che salva i dati in PostgreSQL, si collega a Google Drive e inoltra le chat ai fornitori di IA che configuri.

## Linguaggi e lingue
- App: JavaScript, HTML, CSS (senza framework)
- Server: Rust (axum, sqlx)
- Database: SQL (PostgreSQL)
- Sito web: Astro
- Interfaccia: inglese e spagnolo
