# Launchpad

[English](README.md)

## Qué es
Un panel de inicio personal y multiusuario: atajos, grupos de pestañas, archivos de Google Drive, chat con IA, noticias, calculadora, reloj y planificador en una sola web.

## Cómo funciona
Entras con Google. La interfaz del navegador habla con un servidor Rust, que guarda los datos en PostgreSQL, conecta con Google Drive y envía los chats a los proveedores de IA que configures.

## Lenguajes
- App: JavaScript, HTML, CSS (sin framework)
- Servidor: Rust (axum, sqlx)
- Base de datos: SQL (PostgreSQL)
- Web: Astro
- Interfaz: inglés y español
