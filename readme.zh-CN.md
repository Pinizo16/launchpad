# Launchpad

[English](README.md)

## 这是什么
一个支持多用户的个人主页面板：快捷方式、标签页组、Google 云端硬盘文件、AI 聊天、新闻、计算器、时钟和日程规划，全部集中在一个网页应用中。

## 工作原理
使用 Google 账号登录。浏览器界面与 Rust 服务器通信，服务器将数据存入 PostgreSQL，连接 Google 云端硬盘，并把对话转发给你配置的 AI 服务商。

## 语言
- 应用：JavaScript、HTML、CSS（无框架）
- 服务器：Rust（axum、sqlx）
- 数据库：SQL（PostgreSQL）
- 网站：Astro
- 界面语言：英语和西班牙语
