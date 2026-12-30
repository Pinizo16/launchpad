# Launchpad: documento maestro

Punto de partida antes de tocar el proyecto: qué es, qué busca, cómo debe verse y moverse, y cómo se entrega. El detalle técnico está en [`ARQUITECTURA.md`](ARQUITECTURA.md).

## 1. La idea

Un panel de inicio personal y multiusuario. Lo que normalmente está repartido en muchas pestañas (atajos, grupos de páginas, archivos de Drive, IAs, noticias, calculadora, reloj y planificador) vive en una sola web, con cuenta de Google, en español e inglés e instalable como PWA.

## 2. El objetivo

Que sea la primera página que se abre y que no haga falta salir de ella para las tareas del día. De ahí salen estos criterios:

- **Listo para usar.** Todo lo visible en la app funciona. Las pruebas y demos van en enlaces aparte, nunca dentro de la app real.
- **Comprobado.** Antes de dar algo por hecho se investiga cómo resolverlo y se verifica. Lo que no se haya podido probar se anota.
- **Dopamínico por bueno.** El gusto de usarlo viene de la disposición, la respuesta inmediata y las animaciones, no de llenar la pantalla de color.
- **Tuyo.** Temas, paletas, fondos y ajustes los decide cada usuario.

## 3. Áreas

| Área | Qué resuelve |
|---|---|
| Inicio | Atajos, fijados, recientes, búsqueda, Ctrl+K, notas y tareas |
| Grupos | Abrir varias páginas a la vez |
| Archivos | Almacenamiento propio y varias cuentas de Drive, visor, ZIP, conversión, compartir |
| IAs | Chat con proveedores propios, herramientas, biblioteca y voz |
| Organización | Calculadora, alarmas, temporizador, Pomodoro, zonas horarias, planificador |
| Noticias | Lectura con poco texto y mucho aire |

## 4. Estilo visual

### Principios

1. Superficies por capas (`fondo → elevado → tarjeta → hover`); el contraste lo dan las capas y una línea fina.
2. Un solo color de acento, para lo activo y lo seleccionado.
3. Esquinas amplias y botones en forma de píldora.
4. Aire antes que texto: lo secundario aparece al pasar o enfocar.
5. Todo debe leerse en cualquier paleta: los colores salen de variables, no de valores fijos.

### Color base

| Token | Oscuro (por defecto) | Claro |
|---|---|---|
| `--bg` | `#0f1117` | `#f4f5f7` |
| `--bg-elevated` | `#16181d` | `#ffffff` |
| `--bg-card` | `#1c1f26` | `#ffffff` |
| `--bg-hover` | `#252830` | `#f0f1f3` |
| `--sidebar-bg` | `#12141a` | `#ffffff` |
| `--border` | `#2a2e38` | `#e2e5eb` |
| `--text` | `#e8eaed` | `#1a1d23` |
| `--text-muted` | `#9aa0a6` | `#5f6368` |
| `--text-dim` | `#6b7280` | `#9aa0a6` |
| `--accent` | `#6366f1` | `#4f46e5` |
| `--accent-hover` | `#818cf8` | `#6366f1` |
| `--danger` | `#ef4444` | `#dc2626` |
| `--success` | `#22c55e` | `#16a34a` |
| `--warning` | `#f59e0b` | `#d97706` |

Derivados para contraste en cualquier tema (`motion.css`): `--s1` (texto al 6 % sobre elevado), `--s2` (al 11 %) y `--ln` (línea: texto al 16 %).

Paletas integradas (`app/js/home/appearance.js`):

| Paleta | Base | Fondo | Tarjeta | Texto | Acento |
|---|---|---|---|---|---|
| midnight | oscura | `#0b1020` | `#141b34` | `#e6e9f5` | `#7c8cff` |
| ocean | oscura | `#06141b` | `#0d2530` | `#dff3f7` | `#22d3ee` |
| forest | oscura | `#0c1511` | `#14231c` | `#e3f1e8` | `#34d399` |
| sunset | oscura | `#1a0f14` | `#2a1820` | `#fbe9e4` | `#fb923c` |
| graphite | oscura | `#111214` | `#1b1d20` | `#ececec` | `#94a3b8` |
| contrast | oscura | `#000000` | `#0b0b0b` | `#ffffff` | `#ffd400` |
| rose | clara | `#fdf2f5` | `#ffffff` | `#3b1a24` | `#c2185b` |
| sand | clara | `#f6f1e7` | `#fffdf8` | `#2d2a22` | `#9a6410` |
| sky | clara | `#eef6ff` | `#ffffff` | `#12263f` | `#2563eb` |

### Tipografía e iconos

- **Inter** (400 a 800), con `system-ui` de reserva.
- **Material Symbols Outlined** para los iconos.
- Cifras que cambian: `font-variant-numeric: tabular-nums`.

### Forma y medidas

| Elemento | Valor |
|---|---|
| Radios base `sm / normal / lg` | 8 / 12 / 16 px; en tema oscuro 12 / 18 / 24 px |
| Bloques grandes (búsqueda, categorías, grupos, calculadora) | 28 px |
| Botones principales, secundarios y fantasma | píldora (`999px`) |
| Barra lateral | 280 px; plegada 72 px |
| Cabeceras | 64 px, alineadas |

## 5. Movimiento

Curva común: `--sp: cubic-bezier(.22,1,.36,1)` (arranca rápido y frena suave).

| Momento | Comportamiento | Duración |
|---|---|---|
| Pulsar un botón | escala `.96` | 0,35 s |
| Cambiar de vista | sube 8 px y aparece | 0,45 s |
| Menú lateral | la marca de la sección activa se estira hasta la nueva | 0,35 s |
| Selectores segmentados | píldora que se desliza | 0,35 s |
| Tarjetas al pasar | suben 2 o 3 px | 0,3 s |
| Abrir modal o visor | zoom desde `.96` | 0,35 s |
| Arrastrar archivos | etiqueta que sigue al cursor e inclina; zona que crece | 0,4 s |
| Subida | anillo de progreso que acaba en ✓ | 0,5 s |

Cada animación responde a algo que hace la persona o explica un cambio. Con `prefers-reduced-motion` se desactivan.

## 6. Reglas de construcción

- HTML, CSS y TypeScript sin framework; Bun compila `src/` a JavaScript archivo a archivo, sin empaquetar. Servidor en Rust y PostgreSQL.
- La política de seguridad **no permite estilos en línea**: lo dinámico va por variables CSS o desde JavaScript.
- Los módulos pesados se cargan al abrir su vista (`ext.js`).
- Todo texto en `es` y `en`.
- Tras cambiar TypeScript, CSS o textos: `bun run build`. Los `.js` de `app/` no se editan a mano.

## 7. Cómo se entrega un cambio

1. La entrega llega completa, no por pasos.
2. Interfaz terminada, sin restos de prueba dentro de la app.
3. Comprobado, con lo no verificado anotado.
4. Docs y READMEs actualizados: explicación de lo implementado e imágenes de lo modificado.

## 8. Referencia visual

Capturas existentes de la página de presentación (pueden ir por detrás de la app).

| Oscuro | Claro |
|---|---|
| ![Inicio en oscuro](../assets/media/shots/shot-home-es-dark.webp) | ![Inicio en claro](../assets/media/shots/shot-home-es-light.webp) |
| ![Archivos en oscuro](../assets/media/shots/shot-files-es-dark.webp) | ![Archivos en claro](../assets/media/shots/shot-files-es-light.webp) |
