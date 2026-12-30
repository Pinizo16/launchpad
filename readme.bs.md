# Launchpad

[English](README.md)

## Šta je
Lična početna ploča za više korisnika: prečice, grupe kartica, datoteke s Google Diska, AI chat, vijesti, kalkulator, sat i planer u jednoj web aplikaciji.

## Kako radi
Prijavljujete se putem Googlea. Sučelje u pregledniku komunicira s Rust serverom, koji čuva podatke u PostgreSQL-u, povezuje se s Google Diskom i prosljeđuje razgovore AI pružateljima koje podesite.

## Jezici
- Aplikacija: JavaScript, HTML, CSS (bez frameworka)
- Server: Rust (axum, sqlx)
- Baza podataka: SQL (PostgreSQL)
- Web stranica: Astro
- Sučelje: engleski i španski
