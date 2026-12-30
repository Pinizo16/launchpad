# Launchpad

[English](README.md)

## 概要
ショートカット、タブグループ、Google ドライブのファイル、AI チャット、ニュース、電卓、時計、プランナーを 1 つの Web アプリにまとめた、複数ユーザー対応のパーソナルダッシュボードです。

## 仕組み
Google アカウントでログインします。ブラウザの画面は Rust サーバーと通信し、サーバーはデータを PostgreSQL に保存し、Google ドライブに接続して、設定した AI プロバイダーに会話を転送します。

## 言語
- アプリ：JavaScript、HTML、CSS（フレームワークなし）
- サーバー：Rust（axum、sqlx）
- データベース：SQL（PostgreSQL）
- ウェブサイト：Astro
- 画面の表示言語：英語、スペイン語
