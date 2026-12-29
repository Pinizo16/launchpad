# Launchpad

**English** · [简体中文](readme.zh-CN.md) · [繁體中文](readme.zh-TW.md) · [한국어](readme.ko.md) · [Deutsch](readme.de.md) · [Español](readme.es.md) · [Français](readme.fr.md) · [Italiano](readme.it.md) · [Dansk](readme.da.md) · [日本語](readme.ja.md) · [Polski](readme.pl.md) · [Русский](readme.ru.md) · [Bosanski](readme.bs.md) · [العربية](readme.ar.md) · [Norsk](readme.no.md) · [Português (Brasil)](readme.pt-BR.md) · [ไทย](readme.th.md) · [Türkçe](readme.tr.md) · [Українська](readme.uk.md) · [বাংলা](readme.bn.md) · [Ελληνικά](readme.el.md) · [Tiếng Việt](readme.vi.md)

## What it is
A personal, multi-user home dashboard: shortcuts, tab groups, Google Drive files, AI chat, news, calculator, clock and planner in one web app.

## How it works
You sign in with Google. The browser interface talks to a Rust server, which stores data in PostgreSQL, connects to Google Drive and forwards chats to the AI providers you configure.

## Languages
- App: JavaScript, HTML, CSS (no framework)
- Server: Rust (axum, sqlx)
- Database: SQL (PostgreSQL)
- Website: Astro
- Interface: English and Spanish
