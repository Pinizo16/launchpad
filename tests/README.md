# tests

`npm test` ejecuta la suite de la interfaz con `node:test`. Los tests de Rust están dentro de `backend/src/`.

| Archivo | Qué hace |
|---|---|
| `drive-star.test.js` | Destacar archivos |
| `filetypes.test.js` | Reconocimiento de tipos de archivo |
| `folder-icons.test.js` | Catálogo de iconos |
| `protocol-voice.test.js` | Instrucciones del modo voz |
| `shell-integration.test.js` | Apariencia, paleta, PWA y visor juntos |
| `vendor.test.js` | Las librerías incluidas funcionan |
| `viewer-route.test.js` | Cada tipo va a su visor |
| `voice-orb.test.js` | Esfera animada |
| `voicechat.test.js` | Conversación por voz |
| `vw-parse.test.js` | Imágenes poco comunes |
| `vw-parse-data.test.js` | Texto y datos |
| `vw-parse-bin.test.js` | Binarios, certificados y geometría (necesita `openssl`) |

`fixtures/` contiene las muestras. Los archivos `*.fixture` son claves de prueba, no secretos reales.
