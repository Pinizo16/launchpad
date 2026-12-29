# Launchpad

[English](README.md)

## Was es ist
Ein persönliches Start-Dashboard für mehrere Benutzer: Verknüpfungen, Tab-Gruppen, Google-Drive-Dateien, KI-Chat, Nachrichten, Rechner, Uhr und Planer in einer Web-App.

## So funktioniert es
Du meldest dich mit Google an. Die Oberfläche im Browser kommuniziert mit einem Rust-Server, der Daten in PostgreSQL speichert, Google Drive anbindet und Chats an die von dir eingerichteten KI-Anbieter weiterleitet.

## Sprachen
- App: JavaScript, HTML, CSS (ohne Framework)
- Server: Rust (axum, sqlx)
- Datenbank: SQL (PostgreSQL)
- Website: Astro
- Oberfläche: Englisch und Spanisch
