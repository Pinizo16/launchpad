# Launchpad

[English](README.md)

## Czym jest
Osobisty pulpit startowy dla wielu użytkowników: skróty, grupy kart, pliki z Dysku Google, czat z AI, wiadomości, kalkulator, zegar i planer w jednej aplikacji internetowej.

## Jak działa
Logujesz się przez Google. Interfejs w przeglądarce komunikuje się z serwerem w Rust, który zapisuje dane w PostgreSQL, łączy się z Dyskiem Google i przekazuje czaty do skonfigurowanych przez Ciebie dostawców AI.

## Języki
- Aplikacja: JavaScript, HTML, CSS (bez frameworka)
- Serwer: Rust (axum, sqlx)
- Baza danych: SQL (PostgreSQL)
- Strona: Astro
- Interfejs: angielski i hiszpański
