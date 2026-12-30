# Matriz de capacidades por tipo de archivo

> **Generado** con `bun scripts/gen-capabilities.ts` a partir de `src/app/js/files/filetypes.ts` (fuente de verdad). No editar a mano.
> Las columnas de vista previa, intérprete, conversión y compresión son **decisiones de diseño** para los Bloques 4 y 5: hoy solo el icono y la
> categoría están implementados en la interfaz.

Total: **344** tipos en 10 categorías.

## Decisiones

- **Vista previa**: lo que el navegador reproduce de forma nativa se usa tal cual; el resto, librería JS/WASM cargada bajo demanda (módulos separados) y, si no hay una razonable, conversión en servidor (ffmpeg, ImageMagick, pandoc, LibreOffice) solo si la herramienta existe en el VPS; si no, mensaje claro y descarga.
- **Contenido de terceros** siempre en `iframe sandbox` o Worker; nunca HTML/JS del archivo en el origen de la app.
- **Claves privadas** (`.key` y `.pem` privados): se avisa y no se renderiza el contenido por defecto.
- **Intérprete**: solo lo que corre aislado en el navegador (JS, TS transpilado, Python con Pyodide, HTML/CSS, SQL en memoria, Lua, WebAssembly). C, C++, Rust, Go, Java, PHP, Ruby, shell y similares quedan **solo lectura**: no se ejecuta nada en el servidor de producción. Un runner externo (contenedor sin red, límites de CPU/memoria/tiempo) se evaluará en el Bloque 4.2 como propuesta con pros/contras y coste.
- **Conversión/compresión**: se decide por formato si corre en cliente (WASM, sin subir nada) o en servidor (cola con estado, límites, directorio temporal aislado, argumentos en array y nunca shell con entrada del usuario).

## Audio (38)

| Tipo | Nombre | Icono | Color | Vista previa | Intérprete | Convertir a | Comprimir |
|---|---|---|---|---|---|---|---|
| `.3ga` | 3GPP Audio | `phone_android` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.aac` | AAC | `music_note` | `#8e4ec6` | Navegador · audio | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.ac3` | Dolby AC-3 | `surround_sound` | `#7c66dc` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.adts` | AAC (ADTS) | `music_note` | `#8e4ec6` | Navegador · audio | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.aif` | AIFF | `graphic_eq` | `#6e56cf` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.aiff` | AIFF | `graphic_eq` | `#6e56cf` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.au` | Sun AU | `audio_file` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.caf` | Core Audio | `graphic_eq` | `#6e56cf` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.dfpwm` | DFPWM | `memory` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.dts` | DTS | `surround_sound` | `#7c66dc` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.eac3` | Dolby E-AC-3 | `surround_sound` | `#7c66dc` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.flac` | FLAC | `graphic_eq` | `#6e56cf` | Navegador · audio | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.gsm` | GSM | `mic` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.ircam` | IRCAM | `science` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.m4a` | M4A (AAC) | `music_note` | `#8e4ec6` | Navegador · audio | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.m4b` | Audiolibro M4B | `menu_book` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.mid` | MIDI | `piano` | `#7c66dc` | Librería JS/WASM · midi | — | — | zip, tar.gz, 7z |
| `.mka` | Matroska Audio | `audio_file` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.mmf` | Yamaha SMAF | `ring_volume` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.mp2` | MP2 | `music_note` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.mp3` | MP3 | `music_note` | `#8e4ec6` | Navegador · audio | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.oga` | Ogg Audio | `music_note` | `#a050d4` | Navegador · audio | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.ogg` | Ogg Vorbis | `music_note` | `#a050d4` | Navegador · audio | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.opus` | Opus | `music_note` | `#a050d4` | Navegador · audio | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.pcm` | PCM sin cabecera | `graphic_eq` | `#889096` | Visor hexadecimal | — | wav, mp3, flac | zip, tar.gz, 7z |
| `.ra` | RealAudio | `audio_file` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.raw` | Audio RAW | `graphic_eq` | `#889096` | Visor hexadecimal | — | wav, mp3, flac | zip, tar.gz, 7z |
| `.rso` | RSO | `audio_file` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.sbc` | SBC (Bluetooth) | `bluetooth_audio` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.sf` | Sound Font IRCAM | `science` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.snd` | Sun SND | `audio_file` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.spx` | Speex | `mic` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.tta` | TTA | `graphic_eq` | `#6e56cf` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.voc` | Creative VOC | `audio_file` | `#8e4ec6` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.w64` | Wave64 | `graphic_eq` | `#6e56cf` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.wav` | WAV | `graphic_eq` | `#6e56cf` | Navegador · audio | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.wma` | WMA | `music_note` | `#7c66dc` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |
| `.wv` | WavPack | `graphic_eq` | `#6e56cf` | Servidor · ffmpeg | — | mp3, aac, ogg, opus, flac, wav, m4a | recomprimir (bitrate), zip, tar.gz, 7z |

## Código (67)

| Tipo | Nombre | Icono | Color | Vista previa | Intérprete | Convertir a | Comprimir |
|---|---|---|---|---|---|---|---|
| `.editorconfig` | .editorconfig | `tune` | `#7b8794` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `.gitignore` | .gitignore | `visibility_off` | `#f05133` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `Dockerfile` | Dockerfile | `deployed_code` | `#2496ed` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `Makefile` | Makefile | `build` | `#7b8794` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `.asm` | Ensamblador | `memory` | `#7b8794` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.bash` | Bash | `terminal` | `#4eaa25` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.bat` | Batch | `terminal` | `#4eaa25` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.c` | C | `code` | `#5a7fb8` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.cjs` | JavaScript (CommonJS) | `javascript` | `#e5a400` | Texto (resaltado) | Ejecutar (Worker/iframe sandbox) | — | zip, tar.gz, 7z |
| `.clj` | Clojure | `code` | `#5881d8` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.cmake` | CMake | `build` | `#064f8c` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.cmd` | Batch (cmd) | `terminal` | `#4eaa25` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.coffee` | CoffeeScript | `code` | `#7b5a3c` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.cpp` | C++ | `code` | `#00599c` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.cs` | C# | `code` | `#68217a` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.css` | CSS | `css` | `#2965f1` | Texto (resaltado) | iframe sandbox | — | zip, tar.gz, 7z |
| `.dart` | Dart | `code` | `#0175c2` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.erl` | Erlang | `code` | `#a90533` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.ex` | Elixir | `code` | `#6e4a7e` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.exs` | Elixir (script) | `code` | `#6e4a7e` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.f90` | Fortran | `code` | `#734f96` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.go` | Go | `code` | `#00add8` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.gradle` | Gradle | `code` | `#02303a` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.graphql` | GraphQL | `hub` | `#e10098` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.groovy` | Groovy | `code` | `#4298b8` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.h` | Cabecera C | `code` | `#5a7fb8` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.hpp` | Cabecera C++ | `code` | `#00599c` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.hs` | Haskell | `code` | `#5e5086` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.java` | Java | `code` | `#e76f00` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.jl` | Julia | `code` | `#9558b2` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.js` | JavaScript | `javascript` | `#e5a400` | Texto (resaltado) | Ejecutar (Worker/iframe sandbox) | — | zip, tar.gz, 7z |
| `.json5` | JSON5 | `data_object` | `#e5a400` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.jsx` | JSX | `javascript` | `#1f9ec0` | Texto (resaltado) | Ejecutar (Worker/iframe sandbox) | — | zip, tar.gz, 7z |
| `.kt` | Kotlin | `code` | `#7f52ff` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.less` | Less | `css` | `#1d365d` | Texto (resaltado) | iframe sandbox | — | zip, tar.gz, 7z |
| `.lock` | Fichero de bloqueo | `lock` | `#7b8794` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `.lua` | Lua | `code` | `#2c2d72` | Texto (resaltado) | fengari | — | zip, tar.gz, 7z |
| `.mjs` | JavaScript (módulo) | `javascript` | `#e5a400` | Texto (resaltado) | Ejecutar (Worker/iframe sandbox) | — | zip, tar.gz, 7z |
| `.mk` | Makefile (.mk) | `build` | `#7b8794` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.ml` | OCaml | `code` | `#ee6a1a` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.nim` | Nim | `code` | `#d6a400` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.php` | PHP | `php` | `#777bb3` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.pl` | Perl | `code` | `#39457e` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.proto` | Protocol Buffers | `schema` | `#7b8794` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.ps1` | PowerShell | `terminal` | `#012456` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.py` | Python | `code` | `#3776ab` | Texto (resaltado) | Pyodide (WASM) | — | zip, tar.gz, 7z |
| `.pyi` | Python (stubs) | `code` | `#3776ab` | Texto (resaltado) | Pyodide (WASM) | — | zip, tar.gz, 7z |
| `.r` | R | `code` | `#276dc3` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.rb` | Ruby | `code` | `#cc342d` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.rs` | Rust | `code` | `#b7410e` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.scala` | Scala | `code` | `#dc322f` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.scss` | SCSS | `css` | `#cd6799` | Texto (resaltado) | iframe sandbox | — | zip, tar.gz, 7z |
| `.sh` | Shell | `terminal` | `#4eaa25` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.sol` | Solidity | `token` | `#7b8794` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.svelte` | Svelte | `code` | `#ff3e00` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.swift` | Swift | `code` | `#f05138` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.tf` | Terraform | `cloud` | `#7b42bc` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.ts` | TypeScript | `code` | `#3178c6` | Texto (resaltado) | Transpilar y ejecutar (sandbox) | — | zip, tar.gz, 7z |
| `.tsx` | TSX | `code` | `#3178c6` | Texto (resaltado) | Transpilar y ejecutar (sandbox) | — | zip, tar.gz, 7z |
| `.v` | Verilog | `memory` | `#7b8794` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.vbs` | VBScript | `terminal` | `#4eaa25` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.vhd` | VHDL | `memory` | `#7b8794` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.vue` | Vue | `code` | `#42b883` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.wasm` | WebAssembly | `memory` | `#654ff0` | Texto (resaltado) | Instanciar y listar exports | — | zip, tar.gz, 7z |
| `.wat` | WebAssembly (texto) | `memory` | `#654ff0` | Texto (resaltado) | Instanciar y listar exports | — | zip, tar.gz, 7z |
| `.zig` | Zig | `code` | `#f7a41d` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |
| `.zsh` | Zsh | `terminal` | `#4eaa25` | Texto (resaltado) | Solo lectura (ver decisión) | — | zip, tar.gz, 7z |

## Comprimidos (26)

| Tipo | Nombre | Icono | Color | Vista previa | Intérprete | Convertir a | Comprimir |
|---|---|---|---|---|---|---|---|
| `.7z` | 7-Zip | `folder_zip` | `#f5b800` | Librería JS/WASM · archive | — | — | descomprimir |
| `.apk` | Android APK | `android` | `#3ddc84` | Librería JS/WASM · archive | — | — | descomprimir |
| `.ar` | AR (biblioteca) | `folder_zip` | `#e5a400` | Librería JS/WASM · archive | — | — | descomprimir |
| `.cbz` | Cómic (CBZ) | `auto_stories` | `#d6409f` | Librería JS/WASM · archive-comic | — | — | descomprimir |
| `.crx` | Extensión Chrome | `extension` | `#4285f4` | Librería JS/WASM · archive | — | — | descomprimir |
| `.ear` | Enterprise Archive | `deployed_code` | `#e76f00` | Librería JS/WASM · archive | — | — | descomprimir |
| `.jar` | Java JAR | `coffee` | `#e76f00` | Librería JS/WASM · archive | — | — | descomprimir |
| `.nupkg` | NuGet | `package_2` | `#1f6feb` | Librería JS/WASM · archive | — | — | descomprimir |
| `.tar` | TAR | `folder_zip` | `#e5a400` | Librería JS/WASM · archive | — | — | descomprimir |
| `.tar.bz2` | TAR.BZ2 | `folder_zip` | `#e5a400` | Librería JS/WASM · archive | — | — | descomprimir |
| `.tar.gz` | TAR.GZ | `folder_zip` | `#e5a400` | Librería JS/WASM · archive | — | — | descomprimir |
| `.tar.xz` | TAR.XZ | `folder_zip` | `#e5a400` | Librería JS/WASM · archive | — | — | descomprimir |
| `.tar.zst` | TAR.ZST | `folder_zip` | `#e5a400` | Librería JS/WASM · archive | — | — | descomprimir |
| `.tbz2` | TBZ2 | `folder_zip` | `#e5a400` | Librería JS/WASM · archive | — | — | descomprimir |
| `.tgz` | TGZ | `folder_zip` | `#e5a400` | Librería JS/WASM · archive | — | — | descomprimir |
| `.txt.br` | Texto Brotli | `folder_zip` | `#e5a400` | Servidor · decompress | — | — | descomprimir |
| `.txt.bz2` | Texto BZIP2 | `folder_zip` | `#e5a400` | Servidor · decompress | — | — | descomprimir |
| `.txt.gz` | Texto GZIP | `folder_zip` | `#e5a400` | Servidor · decompress | — | — | descomprimir |
| `.txt.lzma` | Texto LZMA | `folder_zip` | `#e5a400` | Servidor · decompress | — | — | descomprimir |
| `.txt.xz` | Texto XZ | `folder_zip` | `#e5a400` | Servidor · decompress | — | — | descomprimir |
| `.txt.zst` | Texto ZSTD | `folder_zip` | `#e5a400` | Servidor · decompress | — | — | descomprimir |
| `.txz` | TXZ | `folder_zip` | `#e5a400` | Librería JS/WASM · archive | — | — | descomprimir |
| `.war` | Web Archive | `deployed_code` | `#e76f00` | Librería JS/WASM · archive | — | — | descomprimir |
| `.whl` | Python wheel | `package_2` | `#3776ab` | Librería JS/WASM · archive | — | — | descomprimir |
| `.xpi` | Extensión Firefox | `extension` | `#e66000` | Librería JS/WASM · archive | — | — | descomprimir |
| `.zip` | ZIP | `folder_zip` | `#f5b800` | Librería JS/WASM · archive | — | — | descomprimir |

## Datos (50)

| Tipo | Nombre | Icono | Color | Vista previa | Intérprete | Convertir a | Comprimir |
|---|---|---|---|---|---|---|---|
| `.ass` | Subtítulos ASS | `subtitles` | `#d6409f` | Librería JS/WASM · subtitles | — | srt, vtt, ass | zip, tar.gz, 7z |
| `.atom` | Atom | `rss_feed` | `#f76b15` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `.avro` | Avro | `table_chart` | `#0e8fa0` | Librería JS/WASM · table | — | json, xlsx, csv, tsv | zip, tar.gz, 7z |
| `.bib` | BibTeX | `menu_book` | `#b0643c` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `.cbor` | CBOR | `data_object` | `#889096` | Visor hexadecimal | — | — | zip, tar.gz, 7z |
| `.cfg` | Configuración | `tune` | `#7b8794` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.csv` | CSV | `table_chart` | `#2e9d5b` | Librería JS/WASM · table | — | json, xlsx, csv, tsv | zip, tar.gz, 7z |
| `.cue` | Hoja CUE | `album` | `#8e4ec6` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `.db` | Base de datos | `database` | `#0e8fa0` | Librería JS/WASM · sqlite | sql.js en memoria | csv, json | zip, tar.gz, 7z |
| `.desktop` | Lanzador .desktop | `desktop_windows` | `#7b8794` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.dot` | Graphviz DOT | `schema` | `#3e63dd` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.dta` | Stata | `analytics` | `#0e8fa0` | Librería JS/WASM · table | — | json, xlsx, csv, tsv | zip, tar.gz, 7z |
| `.eml` | Correo (EML) | `mail` | `#3e63dd` | Librería JS/WASM · cards | — | — | zip, tar.gz, 7z |
| `.env` | Variables de entorno | `key` | `#e5a400` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.feather` | Feather | `table_chart` | `#0e8fa0` | Librería JS/WASM · table | — | json, xlsx, csv, tsv | zip, tar.gz, 7z |
| `.geojson` | GeoJSON | `map` | `#2e9d5b` | Librería JS/WASM · map | — | geojson, kml, gpx | zip, tar.gz, 7z |
| `.gpx` | GPX | `route` | `#2e9d5b` | Librería JS/WASM · map | — | geojson, kml, gpx | zip, tar.gz, 7z |
| `.h5` | HDF5 | `database` | `#0e8fa0` | Librería JS/WASM · hdf5 | — | — | zip, tar.gz, 7z |
| `.har` | HTTP Archive | `http` | `#7b8794` | Librería JS/WASM · tree | — | json, csv | zip, tar.gz, 7z |
| `.ics` | Calendario (ICS) | `calendar_month` | `#3e63dd` | Librería JS/WASM · cards | — | — | zip, tar.gz, 7z |
| `.ini` | INI | `tune` | `#7b8794` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.json` | JSON | `data_object` | `#e5a400` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.jsonl` | JSON Lines | `data_object` | `#e5a400` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.kml` | KML | `map` | `#2e9d5b` | Librería JS/WASM · map | — | geojson, kml, gpx | zip, tar.gz, 7z |
| `.m3u` | Lista M3U | `queue_music` | `#8e4ec6` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `.mbox` | Buzón (mbox) | `mail` | `#3e63dd` | Librería JS/WASM · cards | — | — | zip, tar.gz, 7z |
| `.msgpack` | MessagePack | `data_object` | `#889096` | Visor hexadecimal | — | — | zip, tar.gz, 7z |
| `.npy` | NumPy array | `analytics` | `#0e8fa0` | Librería JS/WASM · hdf5 | — | — | zip, tar.gz, 7z |
| `.npz` | NumPy comprimido | `analytics` | `#0e8fa0` | Librería JS/WASM · hdf5 | — | — | zip, tar.gz, 7z |
| `.parquet` | Parquet | `table_chart` | `#0e8fa0` | Librería JS/WASM · table | — | json, xlsx, csv, tsv | zip, tar.gz, 7z |
| `.pkl` | Pickle (Python) | `data_object` | `#889096` | Visor hexadecimal | — | — | zip, tar.gz, 7z |
| `.plist` | Property list | `data_array` | `#7b8794` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.pls` | Lista PLS | `queue_music` | `#8e4ec6` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `.properties` | Properties | `tune` | `#7b8794` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.rss` | RSS | `rss_feed` | `#f76b15` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `.sql` | SQL | `database` | `#0e8fa0` | Librería JS/WASM · sqlite | sql.js en memoria | csv, json | zip, tar.gz, 7z |
| `.sqlite` | SQLite | `database` | `#0e8fa0` | Librería JS/WASM · sqlite | sql.js en memoria | csv, json | zip, tar.gz, 7z |
| `.sqlite3` | SQLite | `database` | `#0e8fa0` | Librería JS/WASM · sqlite | sql.js en memoria | csv, json | zip, tar.gz, 7z |
| `.srt` | Subtítulos SRT | `subtitles` | `#d6409f` | Librería JS/WASM · subtitles | — | srt, vtt, ass | zip, tar.gz, 7z |
| `.toml` | TOML | `data_array` | `#9c4221` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.tsv` | TSV | `table_chart` | `#2e9d5b` | Librería JS/WASM · table | — | json, xlsx, csv, tsv | zip, tar.gz, 7z |
| `.url` | Acceso directo web | `language` | `#3e63dd` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `.vcf` | Contacto (vCard) | `contact_page` | `#3e63dd` | Librería JS/WASM · cards | — | — | zip, tar.gz, 7z |
| `.vtt` | Subtítulos WebVTT | `subtitles` | `#d6409f` | Librería JS/WASM · subtitles | — | srt, vtt, ass | zip, tar.gz, 7z |
| `.webmanifest` | Web manifest | `data_object` | `#e5a400` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.xml` | XML | `data_array` | `#5a6570` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.xsd` | XML Schema | `schema` | `#5a6570` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.xsl` | XSLT | `transform` | `#5a6570` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.yaml` | YAML | `data_array` | `#cb3837` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |
| `.yml` | YAML | `data_array` | `#cb3837` | Librería JS/WASM · tree | — | json, yaml, toml, xml, csv | zip, tar.gz, 7z |

## Documentos (43)

| Tipo | Nombre | Icono | Color | Vista previa | Intérprete | Convertir a | Comprimir |
|---|---|---|---|---|---|---|---|
| `.1` | Página de manual (man) | `menu_book` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.adoc` | AsciiDoc | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.ctx` | ConTeXt | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.dbk` | DocBook | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.doc` | Word 97-2003 | `description` | `#3e63dd` | Librería JS/WASM · docx | — | docx, odt, rtf, md, html, txt, epub, pdf | zip, tar.gz, 7z |
| `.docx` | Word | `description` | `#3e63dd` | Librería JS/WASM · docx | — | docx, odt, rtf, md, html, txt, epub, pdf | zip, tar.gz, 7z |
| `.dotx` | Plantilla de Word | `description` | `#3e63dd` | Librería JS/WASM · docx | — | docx, odt, rtf, md, html, txt, epub, pdf | zip, tar.gz, 7z |
| `.epub` | EPUB | `auto_stories` | `#b0643c` | Librería JS/WASM · epub | — | pdf, html, txt, docx | zip, tar.gz, 7z |
| `.fb2` | FictionBook | `auto_stories` | `#b0643c` | Librería JS/WASM · epub | — | pdf, html, txt, docx | zip, tar.gz, 7z |
| `.fods` | ODS plano (XML) | `table_chart` | `#2e9d5b` | Librería JS/WASM · sheet | — | xlsx, ods, csv, tsv, json | zip, tar.gz, 7z |
| `.fodt` | ODT plano (XML) | `description` | `#2e7bd6` | Librería JS/WASM · docx | — | docx, odt, rtf, md, html, txt, epub, pdf | zip, tar.gz, 7z |
| `.haddock` | Haddock | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.htm` | HTML | `html` | `#e5603c` | Navegador · html-sandbox | iframe sandbox | md, docx, pdf, txt, epub, odt | zip, tar.gz, 7z |
| `.html` | HTML | `html` | `#e5603c` | Navegador · html-sandbox | iframe sandbox | md, docx, pdf, txt, epub, odt | zip, tar.gz, 7z |
| `.icml` | InCopy ICML | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.ipynb` | Jupyter Notebook | `science` | `#e5784a` | Librería JS/WASM · notebook | — | md, html, py | zip, tar.gz, 7z |
| `.jats.xml` | JATS XML | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.log` | Registro | `receipt_long` | `#7b8794` | Texto (resaltado) | — | html, md | zip, tar.gz, 7z |
| `.markdown` | Markdown | `markdown` | `#5a6570` | Librería JS/WASM · markdown | — | html, docx, pdf, txt, epub, odt | zip, tar.gz, 7z |
| `.md` | Markdown | `markdown` | `#5a6570` | Librería JS/WASM · markdown | — | html, docx, pdf, txt, epub, odt | zip, tar.gz, 7z |
| `.muse` | Muse | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.odg` | OpenDocument Dibujo | `draw` | `#f76b15` | Servidor · libreoffice | — | pdf, pptx, odp | zip, tar.gz, 7z |
| `.odp` | OpenDocument Presentación | `slideshow` | `#f76b15` | Servidor · libreoffice | — | pdf, pptx, odp | zip, tar.gz, 7z |
| `.ods` | OpenDocument Hoja | `table_chart` | `#2e9d5b` | Librería JS/WASM · sheet | — | xlsx, ods, csv, tsv, json | zip, tar.gz, 7z |
| `.odt` | OpenDocument Texto | `description` | `#2e7bd6` | Librería JS/WASM · docx | — | docx, odt, rtf, md, html, txt, epub, pdf | zip, tar.gz, 7z |
| `.opml` | OPML | `account_tree` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.org` | Org-mode | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.ott` | Plantilla ODT | `description` | `#2e7bd6` | Librería JS/WASM · docx | — | docx, odt, rtf, md, html, txt, epub, pdf | zip, tar.gz, 7z |
| `.pdf` | PDF | `picture_as_pdf` | `#e5484d` | Librería JS/WASM · pdfjs | — | png, txt | optimizar PDF, zip, tar.gz, 7z |
| `.potx` | Plantilla de PowerPoint | `slideshow` | `#f76b15` | Servidor · libreoffice | — | pdf, pptx, odp | zip, tar.gz, 7z |
| `.ppt` | PowerPoint 97-2003 | `slideshow` | `#f76b15` | Servidor · libreoffice | — | pdf, pptx, odp | zip, tar.gz, 7z |
| `.pptx` | PowerPoint | `slideshow` | `#f76b15` | Servidor · libreoffice | — | pdf, pptx, odp | zip, tar.gz, 7z |
| `.rst` | reStructuredText | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.rtf` | Texto enriquecido | `description` | `#3e63dd` | Librería JS/WASM · docx | — | docx, odt, rtf, md, html, txt, epub, pdf | zip, tar.gz, 7z |
| `.tei.xml` | TEI XML | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.tex` | LaTeX | `function` | `#3a7d6b` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.texi` | Texinfo | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.textile` | Textile | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.txt` | Texto | `article` | `#7b8794` | Texto (resaltado) | — | html, md | zip, tar.gz, 7z |
| `.wiki` | Wiki | `article` | `#7b8794` | Servidor · pandoc | — | html, docx, md, txt, pdf, epub, odt | zip, tar.gz, 7z |
| `.xls` | Excel 97-2003 | `table_chart` | `#2e9d5b` | Librería JS/WASM · sheet | — | xlsx, ods, csv, tsv, json | zip, tar.gz, 7z |
| `.xlsx` | Excel | `table_chart` | `#2e9d5b` | Librería JS/WASM · sheet | — | xlsx, ods, csv, tsv, json | zip, tar.gz, 7z |
| `.xltx` | Plantilla de Excel | `table_chart` | `#2e9d5b` | Librería JS/WASM · sheet | — | xlsx, ods, csv, tsv, json | zip, tar.gz, 7z |

## Fuentes (4)

| Tipo | Nombre | Icono | Color | Vista previa | Intérprete | Convertir a | Comprimir |
|---|---|---|---|---|---|---|---|
| `.otf` | OpenType | `font_download` | `#6e56cf` | Navegador · font | — | woff2, woff, ttf, otf | zip, tar.gz, 7z |
| `.ttf` | TrueType | `font_download` | `#7b8794` | Navegador · font | — | woff2, woff, ttf, otf | zip, tar.gz, 7z |
| `.woff` | WOFF | `text_fields` | `#7b8794` | Navegador · font | — | woff2, woff, ttf, otf | zip, tar.gz, 7z |
| `.woff2` | WOFF2 | `text_fields` | `#6e56cf` | Navegador · font | — | woff2, woff, ttf, otf | zip, tar.gz, 7z |

## Imágenes (53)

| Tipo | Nombre | Icono | Color | Vista previa | Intérprete | Convertir a | Comprimir |
|---|---|---|---|---|---|---|---|
| `.apng` | PNG animado | `animation` | `#12a594` | Navegador · image | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.art` | AOL ART | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.avif` | AVIF | `image` | `#12a594` | Navegador · image | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.bmp` | Bitmap | `image` | `#12a594` | Navegador · image | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.cin` | Cineon | `movie_filter` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.cur` | Cursor | `ads_click` | `#12a594` | Navegador · image | — | png | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.dcx` | DCX | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.dds` | DirectDraw Surface | `texture` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.dpx` | DPX | `movie_filter` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.eps` | EPS | `draw` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.fits` | FITS (astronomía) | `satellite_alt` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.gif` | GIF | `gif_box` | `#12a594` | Navegador · image | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.gray` | Gris RAW | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.hdr` | Radiance HDR | `hdr_strong` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.icns` | Icono de macOS | `apps` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.ico` | Icono | `favorite` | `#12a594` | Navegador · image | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.im` | IM | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.jng` | JNG | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.jp2` | JPEG 2000 | `photo` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.jpc` | JPEG 2000 codestream | `photo` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.jpeg` | JPEG | `photo` | `#12a594` | Navegador · image | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.jpg` | JPEG | `photo` | `#12a594` | Navegador · image | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.miff` | MIFF | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.mng` | MNG | `animation` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.msp` | Microsoft Paint | `brush` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.mtv` | MTV | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.palm` | Palm | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.pam` | PAM | `image` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.pbm` | PBM | `image` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.pcd` | Photo CD | `album` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.pcx` | PCX | `image` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.pfm` | PFM | `image` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.pgm` | PGM | `image` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.pict` | PICT | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.png` | PNG | `image` | `#12a594` | Navegador · image | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.pnm` | PNM | `image` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.ppm` | PPM | `image` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.ps` | PostScript | `draw` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.psd` | Photoshop | `layers` | `#1f8fd1` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.rgb` | RGB RAW | `palette` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.sgi` | SGI | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.sun` | Sun Raster | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.svg` | SVG | `polyline` | `#12a594` | Navegador · image | — | png | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.tga` | Targa | `image` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.tif` | TIFF | `photo_library` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.tiff` | TIFF | `photo_library` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.tim` | PlayStation TIM | `sports_esports` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.viff` | VIFF | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.wbmp` | WBMP | `image` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.webp` | WebP | `image` | `#12a594` | Navegador · image | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.wpg` | WordPerfect Graphics | `image` | `#12a594` | Servidor · imagemagick | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.xbm` | XBM | `image` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |
| `.xpm` | XPM | `image` | `#12a594` | Librería JS/WASM · image-decode | — | png, jpg, webp, avif, gif, bmp, tiff, ico | recomprimir (calidad/tamaño), zip, tar.gz, 7z |

## Modelos 3D (10)

| Tipo | Nombre | Icono | Color | Vista previa | Intérprete | Convertir a | Comprimir |
|---|---|---|---|---|---|---|---|
| `.dae` | COLLADA | `view_in_ar` | `#30a46c` | Librería JS/WASM · three | — | — | zip, tar.gz, 7z |
| `.gcode` | G-code | `print` | `#30a46c` | Librería JS/WASM · gcode | — | — | zip, tar.gz, 7z |
| `.glb` | glTF binario | `deployed_code` | `#30a46c` | Librería JS/WASM · three | — | — | zip, tar.gz, 7z |
| `.gltf` | glTF | `deployed_code` | `#30a46c` | Librería JS/WASM · three | — | — | zip, tar.gz, 7z |
| `.mtl` | Material OBJ | `texture` | `#30a46c` | Texto (resaltado) | — | — | zip, tar.gz, 7z |
| `.obj` | Wavefront OBJ | `view_in_ar` | `#30a46c` | Librería JS/WASM · three | — | — | zip, tar.gz, 7z |
| `.off` | OFF | `view_in_ar` | `#30a46c` | Librería JS/WASM · three | — | — | zip, tar.gz, 7z |
| `.ply` | PLY | `view_in_ar` | `#30a46c` | Librería JS/WASM · three | — | — | zip, tar.gz, 7z |
| `.stl` | STL | `view_in_ar` | `#30a46c` | Librería JS/WASM · three | — | — | zip, tar.gz, 7z |
| `.x3d` | X3D | `view_in_ar` | `#30a46c` | Librería JS/WASM · three | — | — | zip, tar.gz, 7z |

## Otros / binarios (13)

| Tipo | Nombre | Icono | Color | Vista previa | Intérprete | Convertir a | Comprimir |
|---|---|---|---|---|---|---|---|
| `.a` | Biblioteca estática | `extension` | `#889096` | Visor hexadecimal | — | — | zip, tar.gz, 7z |
| `.bak` | Copia de seguridad | `settings_backup_restore` | `#889096` | Visor hexadecimal | — | — | zip, tar.gz, 7z |
| `.bin` | Binario | `memory` | `#889096` | Visor hexadecimal | — | — | zip, tar.gz, 7z |
| `.crt` | Certificado | `verified_user` | `#2e9d5b` | Certificado decodificado | — | — | zip, tar.gz, 7z |
| `.dat` | Datos | `memory` | `#889096` | Visor hexadecimal | — | — | zip, tar.gz, 7z |
| `.elf` | Ejecutable ELF | `terminal` | `#889096` | Visor hexadecimal | — | — | zip, tar.gz, 7z |
| `.key` | Clave privada | `vpn_key` | `#e5484d` | No se renderiza (clave privada) | — | — | zip, tar.gz, 7z |
| `.o` | Objeto compilado | `extension` | `#889096` | Visor hexadecimal | — | — | zip, tar.gz, 7z |
| `.pcap` | Captura de red | `lan` | `#889096` | Visor hexadecimal | — | — | zip, tar.gz, 7z |
| `.pem` | PEM | `workspace_premium` | `#2e9d5b` | Certificado decodificado | — | — | zip, tar.gz, 7z |
| `.reg` | Registro de Windows | `app_registration` | `#3e63dd` | Visor hexadecimal | — | — | zip, tar.gz, 7z |
| `.so` | Biblioteca compartida | `extension` | `#889096` | Visor hexadecimal | — | — | zip, tar.gz, 7z |
| `.tmp` | Temporal | `auto_delete` | `#889096` | Visor hexadecimal | — | — | zip, tar.gz, 7z |

## Vídeo (40)

| Tipo | Nombre | Icono | Color | Vista previa | Intérprete | Convertir a | Comprimir |
|---|---|---|---|---|---|---|---|
| `MPEG-TS` | MPEG-TS | `live_tv` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.3g2` | 3GPP2 | `phone_android` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.3gp` | 3GPP | `phone_android` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.asf` | ASF | `video_file` | `#b4308f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.av1.mp4` | MP4 (AV1) | `movie` | `#d6409f` | Navegador · video | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.avi` | AVI | `video_file` | `#b4308f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.divx` | DivX | `video_file` | `#b4308f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.f4v` | Flash MP4 | `smart_display` | `#e5484d` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.flv` | Flash Video | `smart_display` | `#e5484d` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.h264` | H.264 elemental | `movie_edit` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.h265` | H.265 elemental | `movie_edit` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.hevc` | HEVC elemental | `movie_edit` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.hevc.mp4` | MP4 (HEVC) | `movie` | `#d6409f` | Navegador · video | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.ivf` | IVF | `video_file` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.m1v` | MPEG-1 | `video_file` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.m2ts` | Blu-ray M2TS | `hd` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.m2v` | MPEG-2 | `video_file` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.m4v` | M4V | `movie` | `#d6409f` | Navegador · video | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.mkv` | Matroska | `video_file` | `#b4308f` | Navegador · video | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.mov` | QuickTime | `movie` | `#c2338f` | Navegador · video | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.mp4` | MP4 | `movie` | `#d6409f` | Navegador · video | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.mpe` | MPEG | `video_file` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.mpeg` | MPEG | `video_file` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.mpg` | MPEG | `video_file` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.mts` | AVCHD | `hd` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.mxf` | MXF (broadcast) | `videocam` | `#b4308f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.nut` | NUT | `video_file` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.ogm` | Ogg Media | `movie` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.ogv` | Ogg Video | `movie` | `#d6409f` | Navegador · video | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.prores.mov` | QuickTime (ProRes) | `movie` | `#c2338f` | Navegador · video | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.rm` | RealMedia | `video_file` | `#b4308f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.roq` | Quake RoQ | `sports_esports` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.swf` | Flash SWF | `smart_display` | `#e5484d` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.vob` | DVD VOB | `album` | `#d6409f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.vp9.webm` | WebM (VP9) | `smart_display` | `#e5484d` | Navegador · video | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.webm` | WebM | `smart_display` | `#e5484d` | Navegador · video | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.wmv` | WMV | `video_file` | `#b4308f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.xvid` | Xvid | `video_file` | `#b4308f` | Servidor · ffmpeg | — | mp4, webm, mkv, gif, mp3 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.y4m` | YUV4MPEG | `movie_edit` | `#889096` | Visor hexadecimal | — | mp4 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
| `.yuv` | YUV sin cabecera | `movie_edit` | `#889096` | Visor hexadecimal | — | mp4 | recomprimir (CRF/resolución), zip, tar.gz, 7z |
