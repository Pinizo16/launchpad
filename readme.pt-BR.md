# Launchpad

[English](README.md)

## O que é
Um painel inicial pessoal e multiusuário: atalhos, grupos de abas, arquivos do Google Drive, chat com IA, notícias, calculadora, relógio e agenda em um único app web.

## Como funciona
Você entra com o Google. A interface no navegador se comunica com um servidor Rust, que armazena os dados no PostgreSQL, conecta ao Google Drive e encaminha as conversas aos provedores de IA que você configurar.

## Linguagens e idiomas
- App: JavaScript, HTML, CSS (sem framework)
- Servidor: Rust (axum, sqlx)
- Banco de dados: SQL (PostgreSQL)
- Site: Astro
- Interface: inglês e espanhol
