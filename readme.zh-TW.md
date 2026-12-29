# Launchpad

[English](README.md)

## 這是什麼
支援多使用者的個人首頁儀表板：捷徑、分頁群組、Google 雲端硬碟檔案、AI 聊天、新聞、計算機、時鐘和行程規劃，全部整合在一個網頁應用程式中。

## 運作方式
使用 Google 帳號登入。瀏覽器介面與 Rust 伺服器通訊，伺服器將資料儲存在 PostgreSQL、連接 Google 雲端硬碟，並將對話轉送給你設定的 AI 供應商。

## 語言
- 應用程式：JavaScript、HTML、CSS（無框架）
- 伺服器：Rust（axum、sqlx）
- 資料庫：SQL（PostgreSQL）
- 網站：Astro
- 介面語言：英文和西班牙文
