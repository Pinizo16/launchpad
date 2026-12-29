# Launchpad

[English](README.md)

## Nedir
Çok kullanıcılı kişisel bir başlangıç paneli: kısayollar, sekme grupları, Google Drive dosyaları, yapay zekâ sohbeti, haberler, hesap makinesi, saat ve planlayıcı tek bir web uygulamasında.

## Nasıl çalışır
Google ile giriş yaparsınız. Tarayıcıdaki arayüz bir Rust sunucusuyla konuşur; sunucu verileri PostgreSQL’de saklar, Google Drive’a bağlanır ve sohbetleri ayarladığınız yapay zekâ sağlayıcılarına iletir.

## Diller
- Uygulama: JavaScript, HTML, CSS (framework yok)
- Sunucu: Rust (axum, sqlx)
- Veritabanı: SQL (PostgreSQL)
- Web sitesi: Astro
- Arayüz: İngilizce ve İspanyolca
