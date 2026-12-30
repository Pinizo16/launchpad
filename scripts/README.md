# scripts

Se ejecutan desde la raíz del proyecto.

| Script | Qué hace |
|---|---|
| `build.ts` | Compila `src/` a JavaScript (`bun run build` comprueba tipos, compila y sella; `--check` solo comprueba) |
| `stamp-assets.ts` | Actualiza las versiones `?v=` (`npm run stamp`; `--check` solo comprueba) |
| `cron-local.sh` | Llama al cron cada minuto en local |
| `gen-capabilities.ts` | Genera `docs/archivos-capacidades.md` |
| `gen-folder-icons.py` | Genera el catálogo de iconos y sus textos |
| `vendor.sh, vendor/` | Regenera `app/vendor` (Node 22.13 o superior y Bun) |
