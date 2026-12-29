# Launchpad

[English](README.md)

## 소개
바로가기, 탭 그룹, Google 드라이브 파일, AI 채팅, 뉴스, 계산기, 시계, 플래너를 하나의 웹 앱에 모은 다중 사용자용 개인 홈 대시보드입니다.

## 작동 방식
Google 계정으로 로그인합니다. 브라우저 화면은 Rust 서버와 통신하며, 서버는 데이터를 PostgreSQL에 저장하고 Google 드라이브에 연결하며 대화를 설정한 AI 제공업체로 전달합니다.

## 언어
- 앱: JavaScript, HTML, CSS (프레임워크 없음)
- 서버: Rust (axum, sqlx)
- 데이터베이스: SQL (PostgreSQL)
- 웹사이트: Astro
- 인터페이스: 영어, 스페인어
