# Modo voz a pantalla completa (esfera animada)

## Cómo funciona

| Pieza | Fichero | Papel |
|---|---|---|
| Bucle de conversación | `app/js/ai-voicechat.js` | escuchar → enviar → esperar respuesta → leerla → escuchar. **Sin cambios de lógica**; ahora publica su estado al overlay. |
| Esfera | `app/js/ai-voice-orb.js` | `LPVoiceOrb.mount(container) → { setState(s), setLevel(0..1), dissolve(), destroy() }`. Solo refleja el estado. |
| Estilos del overlay | `app/css/ai-voice-orb.css` | pantalla completa, siempre oscuro, `--voice-blue` retocable. |
| Carga | `app/js/ext.js` | módulo `aivoiceorb` (JS + CSS bajo demanda al activar la conversación). |

Estados: `listening | thinking | speaking | idle` (`idle` = micrófono en pausa).

- **Escuchando**: esfera pequeña, azul tenue, respirando; late al llegar palabras del reconocimiento (`onspeechstart`/`onresult`).
- **Pensando**: la esfera de la referencia: retícula de Fibonacci blanca que gira con deformación orgánica (ruido Perlin 3D). Entrada: nube dispersa → esfera.
- **Hablando**: azul sólido y luminoso con resplandor; pulsa y se deforma con una envolvente de voz.
- **Transiciones**: solo cambian parámetros objetivo que se interpolan; cada cambio de estado añade un «soplo» que reorganiza las partículas. Al terminar, la esfera se deshace en partículas y el overlay se cierra con fundido.

### Envolvente de la voz
`speechSynthesis` no entrega audio, así que `speechEnvelope()` combina un impulso por palabra/frase (eventos `onboundary`, decae en ~160 ms) con una base suave. Si hace >650 ms que no llega ningún evento (muchas voces de red no los emiten) usa una envolvente simulada con ritmo parecido al habla.

### Rendimiento y accesibilidad
- Canvas 2D, 4000 puntos en escritorio y 2400 en móvil / ≤4 GB; `devicePixelRatio` ≤ 2; se adapta a redimensionar y rotar.
- Si el FPS medio cae por debajo de ~38 de forma sostenida, baja un 25 % los puntos (mínimo 900).
- Pestaña oculta: se cancela el `requestAnimationFrame`; al volver se reanuda.
- `prefers-reduced-motion`: esfera casi estática (sin giro, sin deformación ni nube animada); el cambio de estado se sigue notando por color y escala y el bucle se duerme al asentarse.
- Overlay `role="dialog"` `aria-modal="true"`, región `aria-live="polite"` con «Escuchando / Pensando / Hablando / Micrófono en pausa», foco atrapado (Tab/Shift+Tab), fondo `inert`, foco devuelto al botón al cerrar. Escape y el botón **Terminar** cierran todo y paran voz y micrófono. Botones de silenciar micrófono y de ocultar subtítulos (se recuerda en `localStorage`).
- Los avisos (toast) salen **después** de cerrar el overlay; mientras tanto el motivo se ve en el propio overlay.
- Si la esfera no carga, se usa la barra pequeña de antes.

### Decisiones
- Canvas 2D y no WebGL: con 4000 puntos basta y no añade dependencias. Si hiciera falta WebGL, three.js ya se carga bajo demanda para los modelos 3D (Bloque 4).
- Silenciar no cierra la conversación: la IA puede seguir hablando y, al terminar, no escucha hasta reactivar.

## El botón de conversación no aparece: cómo diagnosticarlo
Desde la consola, con la vista **IAs** abierta:

```js
LPVoiceChat.diagnose()   // si LPVoiceChat no existe, el módulo no se ha cargado (ver 5)
```

Devuelve un informe con `motivos` en lenguaje claro. Causas, de más a menos frecuente:

1. **Contexto no seguro**: hace falta HTTPS o `localhost` (`window.isSecureContext`).
2. **Navegador sin `SpeechRecognition`** (Firefox; Brave lo trae desactivado) o sin `speechSynthesis`: usa Chrome o Edge. Sin `SpeechRecognition` no hay ni micrófono ni conversación.
3. **Ajuste desactivado**: Ajustes › IAs › **Extras** › voz (gobierna el micrófono *y* el botón de conversación).
4. **Micrófono bloqueado por el servidor** (`Permissions-Policy`): el `.htaccess` desplegado debe decir `microphone=(self)`. El botón sí aparece, pero falla al usarlo con un aviso.
5. **JS antiguo en caché / sin sellar**: el `?v=` de `app/index.html` debe cambiar cuando cambia cualquier `app/js/*.js`, `app/css/*.css` o `app/i18n/*.json`. Los módulos cargados bajo demanda heredan el `?v=` de `ext.js`. Comprueba `node scripts/stamp-assets.js --check` (debe salir con 0; si no, ejecuta `node scripts/stamp-assets.js` y despliega `app/index.html`). En la consola, `diagnose().versionDeAssets` es el `?v=` que ha cargado el navegador.
6. **El módulo del chat no se montó**: los botones los crea `ai-ext.js` cuando la vista IAs está activa y existen `.ai-comp-row` y `#aiHead`. Mira la pestaña Network (404 de algún `js/ai-*.js`) y la consola.

Hallazgo: el zip original ya llegaba con `stamp-assets.js --check` fallando (`app/index.html` sin sellar), por lo que un navegador con caché podía seguir usando JS anterior. Es una causa plausible de «el botón no sale» tras un despliegue, aunque aquí no se ha podido confirmar contra tu servidor.

## Referencia
`docs/referencias/db-thinking-sphere.webm` (618×600, 60 fps, ~15 s).

## Cómo se probó
- `npm test`: `tests/voice-orb.test.js` (funciones puras, 1 punto por partícula y fotograma, dpr ≤ 2, pausa con pestaña oculta, `destroy`, reducción de movimiento, degradación por FPS, `dissolve`).
- Fuera del repo (no añade dependencias): render real de fotogramas con `node-canvas` para comparar con la referencia, y pruebas de overlay y de aparición del botón con `jsdom` (flujo completo, silenciar, foco/Tab/Escape, error de micrófono, fallback a la barra, cascada de carga de `ext.js`).
- **No probado**: audio real, `SpeechRecognition`/`speechSynthesis` reales en Chrome, FPS reales en móviles, ni el aspecto en un navegador real (solo fotogramas renderizados con node-canvas).

## Ajustes de la segunda ronda (2026-12-17)

### Esfera más lenta al hablar
Antes los puntos se movían a ~70 px/s (medido por índice de partícula, esfera de 600×500) y ahora a ~7 px/s (−89 %), muy por debajo de «pensando» (~27 px/s) pero con la deformación visible. Cambios: giro y velocidad del ruido más bajos, suavizado lento del nivel de voz (los pulsos se ven como ondas, no vibran), onda viajera más lenta y envolvente de voz con frecuencias bajas. `tests/voice-orb.test.js` protege la velocidad. (Con `prefers-reduced-motion` el nivel no se suaviza para que el bucle se duerma.)

### La IA sabe que es una conversación por voz
`ai-voicechat.js` marca `K.st.voice = true` mientras está activa. `ai.js` entonces:
- añade al prompt del sistema el bloque `VOICE_BASE` (+ `VOICE_TOOLS` si hay herramientas) de `ai-protocol.js`: respuestas breves y habladas, **sin Markdown/URLs/símbolos y con números, fechas, horas, unidades y moneda escritos en palabras** (con el género correcto: «doscientas cincuenta mil especies»);
- apaga el razonamiento (`reasoning: false`) → «piensa menos»;
- fuerza el progreso (`<status>`) aunque el ajuste esté desactivado, porque ahora el estado se **dice en voz alta**: en voz es una frase natural en primera persona («No tengo datos actualizados, déjame comprobarlo un momento.»), con límite de 160 caracteres en lugar de 80.
Red de seguridad en cliente (`spokenNumbers`): si el modelo escribe «250.000» o «250000» se convierte a palabras antes de sintetizar. Solo enteros con separador de miles y enteros de 5+ cifras; decimales, fechas, versiones y años no se tocan. **Limitación:** el cliente no conoce el género del sustantivo («doscientos cincuenta mil especies»); lo correcto lo escribe el modelo siguiendo el prompt.

### Habla mientras trabaja
La respuesta ya no se lee al final: `harvest()` va sacando frases nuevas **mientras se genera** — primero el `<status>` de cada solicitud que pide una herramienta, luego el texto de la respuesta frase a frase (sin leer bloques de código ni frases a medias). La cola de voz se rellena sola y la esfera alterna: azul mientras suena una frase, «pensando» mientras espera al modelo o a una herramienta.

### Interrumpir
- **Por voz:** mientras piensa o habla hay un oyente de interrupción. Si oye algo que no es el **eco** de la propia IA (`isEcho`: ≥ 60 % de sus palabras ya están en lo que está sonando) se corta la voz, se aborta la generación y ese mismo reconocedor pasa a ser la escucha normal, sin perder las primeras palabras.
- **Botón «Interrumpir»** (visible solo mientras piensa o habla) y **toque en la esfera**: cortan voz y generación y pasan a escuchar. El foco no se pierde al ocultarse el botón.
- **Limitación importante:** con altavoces y sin cancelación de eco del sistema, el micrófono oye a la IA; el filtro de eco ayuda pero no es infalible (con auriculares no hay problema). Silenciar el micrófono desactiva también la interrupción por voz; el botón sigue funcionando.
- Si la IA falla, lo dice en voz alta («Ha habido un error con la respuesta.»).

### Cómo se probó
- `npm test`: `tests/voicechat.test.js` (números es/en, eco, cosecha de frases), `tests/protocol-voice.test.js` (prompt de voz y `<status>`), `tests/voice-orb.test.js` (velocidad).
- Fuera del repo (jsdom): chat simulado que genera en streaming con herramientas. Comprobado: estado dicho antes de la respuesta, número en palabras, voz antes de terminar la generación, alternancia pensando/hablando, interrupción por voz (el eco no interrumpe, una frase distinta sí y no pierde lo dicho), botón y toque, error hablado y silenciar. Esta prueba encontró un fallo real (el contexto de eco no incluía la frase que estaba sonando), ya corregido.
- **No probado:** reconocimiento y síntesis reales en Chrome, calidad del eco con tus altavoces, ni cuánto obedece cada proveedor/modelo al prompt de voz.
