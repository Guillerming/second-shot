# Second Shot

Editor de vídeo de escritorio (Mac) con el reencuadre 360 dentro de la propia línea de tiempo. Un clip 360 y uno normal conviven en la misma secuencia: giras la cámara virtual arrastrando en el monitor, animas el encuadre con keyframes y exportas a MP4, sin pasar antes por otro programa.

El montaje y la exportación ocurren en tu equipo. Los vídeos se usan desde donde están, sin copiarlos ni subirlos a ningún sitio. La excepción es Magic Edit, que solo funciona si lo usas tú o un agente al que se lo pidas: envía al proveedor elegido textos y fotogramas sueltos, nunca los vídeos. Ver «Magic Edit» y «Qué sale de tu equipo».

## Arrancar

Hace falta Node 22.

```bash
npm install
```

```bash
npm run dev
```

Se abre la ventana de la app. Si ya había una abierta con este comando, la cierra y arranca de nuevo. Los cambios en el código de la interfaz se ven al momento; los de la carpeta `electron/` piden volver a lanzar el comando.

Para probar sin material propio, genera cuatro clips sintéticos (necesita ffmpeg) y pulsa «Cargar clips de ejemplo» en el panel de medios:

```bash
npm run samples
```

## Instalarla como una app más

```bash
npm run dist
```

Deja en `release/` la app (`mac-arm64/Second Shot.app`), un instalador `.dmg` y la app comprimida en `.zip` (de ella se actualizan las copias ya instaladas), para Mac con chip de Apple. En el Mac donde se construye abre sin avisos.

La app va firmada solo en local, sin cuenta de desarrollador de Apple. Si el `.dmg` llega a otro Mac por internet, macOS la bloquea la primera vez: hay que ir a Ajustes del Sistema, Privacidad y seguridad, y pulsar «Abrir igualmente».

## Versiones y actualizaciones

La versión es la de `package.json`. La app la enseña en la barra superior, junto al nombre, y en «Acerca de Second Shot».

Al abrirse, la app pregunta a GitHub qué versión está publicada. Si hay una más nueva, el número de la barra pasa a decir «Actualizar a…». Al pulsarlo se abre «Actualizaciones» (también en el menú Second Shot, «Buscar actualizaciones…»), que dice cuánto pesa la descarga. Al aceptar, la app descarga la versión nueva, comprueba que es el archivo publicado (tamaño y huella SHA-512), se sustituye a sí misma y se reinicia. El proyecto se guarda antes de reiniciar. Si algo falla, queda la app que había. La comprobación al abrir se apaga en ese mismo diálogo.

Las versiones se publican como «releases» de GitHub (cada release es una versión con sus archivos de descarga). El repositorio está escrito en un solo sitio, `electron/update/feed.mjs`, y tiene que ser público: la app no lleva ninguna clave. Publicar una versión:

```bash
npm version minor
```

```bash
npm run release -- "Qué cambia en esta versión"
```

El primero sube el número (también vale `patch` o `major`). El segundo empaqueta y crea la release con el instalador, el `.zip`, la lista `latest-mac.yml` que leen las apps instaladas y una copia del instalador con nombre fijo, `Second-Shot-arm64.dmg`, para que un mismo enlace descargue siempre el último. Necesita la orden `gh` con la sesión iniciada.

Lo que no garantiza: la descarga se valida contra lo publicado en GitHub, no contra una firma de Apple, porque no hay cuenta de desarrollador. Sin probar todavía con una versión publicada de verdad ni con una copia instalada desde un `.dmg` descargado por el navegador, donde macOS puede pedir permiso para que la app se sustituya («Gestión de apps»); en ese caso la app lo explica y deja instalar a mano.

## Qué sale de tu equipo

- **La consulta de versión** a GitHub, al abrir la app. Se apaga en «Actualizaciones».
- **Magic Edit** comprueba la clave con su proveedor al guardarla. Solo envía material cuando se pide un montaje. Ver «Magic Edit».
- **La descarga de un modelo de Whisper**, solo cuando la pides.

## Proyectos y archivos

- Un proyecto es un archivo `.secondshot` que guardas donde quieras (⌘S). Contiene el montaje y las rutas de los vídeos, no los vídeos.
- Una vez guardado, cada cambio se escribe solo en ese archivo. No hay que volver a guardar.
- Antes del primer guardado el trabajo tampoco se pierde: se conserva entre sesiones en la carpeta de datos de la app.
- Con un proyecto todavía sin guardar, «Nuevo proyecto» y «Abrir» preguntan antes de sustituirlo.
- Al abrir la app vuelve el último proyecto, con sus medios conectados.
- Si mueves o renombras la carpeta de los vídeos, el panel de medios avisa de los que faltan. Con «Localizar» señalas uno y los demás se buscan en esa misma carpeta.
- La exportación se escribe en un archivo temporal junto al destino y solo lo sustituye al terminar. Cancelar no deja restos ni estropea un vídeo anterior con el mismo nombre.

## Qué hace hoy

Medios
- Importa MP4, MOV, MKV, WebM y `.insv`, audio (MP3, WAV, M4A, OGG, FLAC) e imágenes (PNG, JPG, WebP, AVIF, GIF), arrastrando o con el selector.
- Respeta la rotación de los vídeos de móvil.
- Detecta si un vídeo es 360 por su forma (2:1) y deja corregirlo a mano en el inspector.
- Trabaja con las rutas reales de los archivos, sin permisos que renovar.

Línea de tiempo
- Pistas de vídeo, de audio y de subtítulos.
- Mover, recortar, cortar (S), eliminar y eliminar cerrando el hueco.
- Imán a los bordes de otros clips y al cursor.
- Velocidad por clip, de 0,1× a 16×: cámara lenta o rápida para vídeo, audio y secuencias anidadas. El sonido va a la misma velocidad que la imagen, así que sube o baja de tono con ella. Los keyframes se quedan sobre las mismas imágenes.
- Deshacer y rehacer.

Secuencias
- Un proyecto tiene varias secuencias, cada una con su pestaña sobre la línea de tiempo y su tarjeta en la biblioteca.
- Una secuencia se monta dentro de otra como un clip más (arrastrándola desde la biblioteca).
- «Anidar la selección» mueve los clips elegidos a una secuencia propia y deja un solo clip en su lugar. Doble clic sobre él la abre.

360
- Giro, inclinación, alabeo y campo de visión por clip.
- Lente normal o gran angular (estereográfica), que llega hasta el efecto «planeta».
- Keyframes con interpolación suave en cualquier propiedad.
- Lectura directa de 360 de dos lentes sin coser. Experimental: ver límites.

Composición
- Imágenes y títulos como clips, con posición, escala, rotación y opacidad.
- Títulos con fuente, tamaño, peso, color, contorno, sombra y caja de fondo.
- Nueve modos de fusión (multiplicar, trama, superponer, luz suave…).
- Máscaras por clip: rectángulo, elipse, trazado a mano (puntos en esquina o en curva) e imagen en blanco y negro. Se combinan sumando, restando o intersecando, con inversión, desvanecido del borde y opacidad, y se editan sobre el monitor.

Color
- Por clip: exposición, brillo, contraste, niveles (negros, blancos, medios tonos), saturación, temperatura, matiz, tono y coloración. Cada ajuste tiene su deslizador y su número; doble clic en el deslizador lo devuelve a su sitio.
- Histograma de la imagen final, siempre a la vista en la pestaña Color, con rojo, verde, azul y luminosidad.
- Niveles sobre el histograma de lo que entra en ellos: se arrastran el punto negro, los medios tonos y el punto blanco, y «Automático» coloca los dos extremos donde empieza y acaba la imagen.
- Capas de ajuste: un clip que no muestra nada y corrige todo lo que tiene debajo.
- Filtros incluidos, entre ellos un perfil plano para etalonar después, y tablas de color propias en formato `.cube` (LUT).
- Perfil por cámara: una corrección, con su LUT de entrada si hace falta, que comparten todos los archivos de esa cámara.
- «Igualar el color entre cámaras» mide unos fotogramas de cada una y propone la corrección que las acerca a la cámara de referencia. Es una aproximación de partida, no un etalonaje.

Subtítulos
- Pistas de subtítulos con un estilo por pista.
- Lee y escribe archivos `.srt`.
- Al exportar se pueden incrustar en la imagen.
- Transcripción automática del audio con Whisper, como complemento opcional. Ver «Transcripción».

Sonido
- Volumen, silencio y fundidos de entrada y salida, que afectan a imagen y audio.

Inspector
- Repartido en pestañas: Clip (fuente, encuadre, transformación, tiempo), Texto, Máscaras, Color y Sonido. Sin nada seleccionado, Secuencia y Color (cámaras y tablas de color). La pestaña elegida se mantiene al cambiar de clip.

Exportación
- MP4 con H.264 y AAC al tamaño y los fotogramas de la secuencia.
- Formatos horizontales, vertical 1080 × 1920, cuadrado o a medida.

Magic Edit
- Cuentas tu idea en voz alta, eliges los archivos y la app monta una primera versión editable. Ver «Magic Edit».

Agentes
- Un agente de IA puede manejar la app entera por MCP. Ver «Agentes».

## Transcripción

Whisper es un modelo de reconocimiento de voz. Aquí es un complemento opcional: la app no lo trae dentro y no descarga nada hasta que lo pides en Subtítulos, «Transcribir el audio».

- Es gratis y se ejecuta en tu Mac. El audio no sale del equipo.
- El diálogo dice cuánto pesa cada modelo antes de descargarlo: Rápido (66 MB), Equilibrado (139 MB) y Preciso (512 MB).
- Los modelos vienen de Hugging Face (`onnx-community/whisper-*`), fijados a una revisión concreta. Cada archivo se comprueba contra el tamaño y la huella publicados (`electron/whisper/models.json`) antes de instalarse: una descarga alterada o cortada se rechaza.
- Se guardan en la carpeta de datos de la app y se quitan desde el mismo diálogo.
- El idioma se elige o se detecta: con «Detectar el idioma» el modelo lo decide con el primer tramo en el que oye voz, y el aviso final dice cuál eligió.
- El resultado llega como subtítulos en una pista nueva, para repasarlos: una transcripción automática siempre trae algún error.

`node scripts/whisper-manifest.mjs` regenera esa lista. Con `--latest` la fija a la última revisión publicada.

## Magic Edit

El botón de la esquina (⇧⌘M) abre una conversación: pide tu idea, los archivos, para qué es el vídeo y un último apunte. Se contesta hablando o escribiendo. Al terminar abre en la línea de tiempo una secuencia por cada formato que haga falta (horizontal, vertical o cuadrado). Un solo ⌘Z lo deshace todo.

- **Vídeo hablado:** quita repeticiones, tomas falsas y silencios, corta en las pausas y pone subtítulos si los pides.
- **Montaje con música:** elige planos y los corta al ritmo de la canción. En los clips 360 elige hacia dónde mirar.
- En **Archivo → Ajustes de Magic Edit** puedes elegir Claude con tu clave de API de Anthropic o ChatGPT con tu clave de API de OpenAI. Cada proveedor factura su API por separado. La app comprueba la clave consultando los modelos disponibles y la guarda cifrada en el Mac. Puedes guardar ambas, activar una o quitar una clave.
- Solo el proveedor activo recibe tus instrucciones, los nombres de los archivos, el tipo, la duración y las dimensiones, las transcripciones con sus tiempos y fotogramas reducidos. La voz, el audio y los vídeos se quedan en tu Mac. Si falla la conexión, la app no cambia de proveedor.
- **Whisper** hace falta para hablarle y para entender lo que se dice en los clips. Sin él se contesta escribiendo, y el montaje se decide solo por la imagen.

## Agentes

MCP (Model Context Protocol) es el protocolo con el que agentes como Claude Code, Claude Desktop o Codex manejan otros programas. Second Shot incluye un servidor MCP: el agente ve el proyecto abierto y puede importar, montar, reencuadrar, etalonar, rotular, subtitular y exportar. Cada orden se ve en la app al momento y es un paso de deshacer.

Para conectarlo, en Claude Code:

```bash
claude mcp add second-shot -- node /ruta/a/second-shot/bin/second-shot-mcp.mjs
```

En la app instalada, Archivo, «Conectar un agente (MCP)…» muestra la orden con la ruta exacta y la configuración para otros agentes.

Cómo funciona y qué protege:

- El agente arranca `bin/second-shot-mcp.mjs`, un programa sin dependencias que le habla por su entrada y salida estándar y pasa cada petición a la app abierta.
- La app escucha solo en este equipo (127.0.0.1, puerto al azar) y solo acepta peticiones con una clave que escribe en un archivo que nada más puede leer tu usuario. Las peticiones que vienen de un navegador se rechazan.
- Con la app cerrada, el agente sigue viendo la lista de herramientas, pero cada orden le responde que abra la app.
- Las órdenes que escriben archivos (exportar, guardar, `.srt`) no sustituyen uno existente si no se pide expresamente.
- Se apaga en Archivo, «Permitir el control por agentes».

Para Magic Edit, `magic_settings_get` muestra las conexiones y la selección. Con `magic_settings_edit` el agente puede pedirte que confirmes un cambio de conexión en el Mac. Con `magic_settings_open` abre los ajustes para que gestiones las claves tú. El MCP no acepta ni devuelve claves. `sequence_magic_edit` usa la misma conexión que la interfaz.

Las herramientas siguen el patrón `entidad_verbo`, como `clip_add`, `clip_edit`, `clip_delete`, y lo mismo para `sequence`, `track`, `keyframe`, `mask`, `asset`, `camera`, `lut` y `subtitle`. Además: `project_get`, `reference_get`, `sequence_get`, `sequence_nest`, `sequence_magic_edit`, `clip_split`, `subtitle_import_srt`, `subtitle_export_srt`, `subtitle_transcribe`, `video_export`, `project_save`, `project_undo` y otras. La lista completa con sus argumentos está en `electron/mcp/tools.json`.

## Atajos

| Tecla | Acción |
|---|---|
| Espacio | Reproducir o pausar |
| ← → | Un fotograma (con Mayús, diez) |
| Inicio, Fin | Principio y final |
| S, ⌘K | Cortar en el cursor |
| Supr | Eliminar (con Mayús, cerrando el hueco) |
| ⌘Z, ⇧⌘Z | Deshacer y rehacer |
| ⌘S, ⇧⌘S | Guardar y guardar como |
| ⌘O, ⌘N | Abrir y nuevo proyecto |
| ⌘I, ⌘E | Importar medios y exportar |
| + − | Zoom de la línea de tiempo (o ⌘ + rueda) |

En el monitor: arrastrar gira la vista 360 o mueve un clip normal, la rueda cambia el zoom o la escala, y Alt + arrastrar nivela el horizonte. Con una máscara en edición: arrastrar la mueve, los tiradores la redimensionan y giran, y en un trazado un clic añade un punto, Alt + clic lo quita y doble clic lo cambia entre esquina y curva. Esc sale de la máscara.

## Límites conocidos

- **`.insv` sin coser:** une las dos lentes con un modelo de ojo de pez genérico y sin estabilizar. Está probado con un archivo sintético, no con material real de una cámara. Lo fiable hoy es exportar la esfera completa desde Insta360 Studio y reencuadrar aquí.
- **Sin proxies:** el material se descodifica a tamaño completo. Ver «Rendimiento».
- **HDR:** los clips HDR del iPhone se muestran con la conversión por defecto del motor, sin ajuste propio.
- **Sin ProRes:** el motor de la app no lo descodifica. Es lo primero que resolvería llamar a FFmpeg desde la app.
- **Solo Mac con chip de Apple** en el instalador. El código no tiene nada específico de Mac salvo el empaquetado.
- **Sin transiciones entre clips.**
- **Velocidad:** el tono del sonido cambia con ella (no hay corrección de tono) y es constante en todo el clip (no hay rampas). A velocidades altas la vista previa puede ir a saltos, porque descodifica todos los fotogramas intermedios (sin medir todavía); la exportación es exacta.
- **Máscaras:** los puntos de un trazado son esquina o curva automática, sin tiradores para ajustar la curva a mano. Una máscara no se anima con keyframes: se mueve con su clip si se marca «siguen al clip».
- **Transcripción:** probada el 2026-12-26 con los tres modelos descargados y una voz sintética del Mac, en español y en inglés: 15 segundos de audio tardan entre 1 y 6 segundos según el modelo. Con el modelo Rápido el español sale con errores; Equilibrado y Preciso lo escribieron bien. Sin probar con grabaciones reales (ruido, música, varias voces) ni con audios largos. El idioma se detecta una vez por secuencia, así que una que mezcle idiomas se escribe entera en el primero que se oye. Usa el procesador, no la gráfica.
- **Magic Edit:** probado el 2026-12-29 con material sintético y Claude Code: un vídeo hablado de 25 segundos y un montaje con música y clips 360. Sin probar con grabaciones reales, con un micrófono real ni con una clave de API de verdad. Hasta 40 archivos por montaje. No pone títulos ni efectos.
- **Tablas `.cube`:** los filtros incluidos están comprobados en la app; la carga de un `.cube` propio solo en las pruebas de lógica.

## Rendimiento

Medido el 2026-12-23 en un MacBook con M1 Pro y 16 GB, con clips sintéticos de 10 segundos en HEVC:

| Clip | Reproducción | Saltar a otro punto | Exportar 10 s a 1080p |
|---|---|---|---|
| 360 de dos lentes, 2 × 3840 × 3840 a 30 fps (formato 8K de la X4) | tiempo real, sin fotogramas perdidos | 10 a 110 ms | 4 s |
| 360 ya cosido, 7680 × 3840 a 30 fps | tiempo real | 75 a 120 ms | 3,6 s |
| 4K a 60 fps y 10 bits (como un iPhone) | tiempo real | 35 a 50 ms | 3,1 s |

La descodificación y la codificación las hace el chip de vídeo del Mac, y cada fotograma llega a la tarjeta gráfica sin copias (0,16 ms por fotograma). La app ocupa unos 700 MB de memoria con un clip 8K abierto.

Una secuencia larga, medida el 2026-12-26 en el mismo equipo: 7 minutos montados con siete cortes de una grabación de pantalla de 23 minutos (2560 × 1440, H.264 y AAC) se exportan a 1080p en 63 segundos.

Lo que estas cifras no cubren: archivos reales de cámara (más bitrate y otra estructura interna) y varias capas 8K a la vez.

## Cómo está hecho

- `electron/`: la ventana, el menú y los diálogos del sistema (`main.mjs`), y el puente que da a la interfaz acceso al disco (`preload.cjs`). La lectura y la escritura de vídeo ocurren en el propio proceso de la interfaz, sin viajes entre procesos.
- `electron/whisper/`: la descarga verificada de los modelos y el proceso aparte donde se transcribe.
- `electron/magic/` y `electron/claude/` gestionan las conexiones, las peticiones y las claves cifradas.
- `electron/update/`: qué versión hay publicada, la descarga verificada de la nueva y la sustitución de la app.
- `electron/mcp/`: la puerta local por la que entran los agentes y la lista de herramientas.
- `bin/second-shot-mcp.mjs`: el servidor MCP que arrancan los agentes.
- `src/platform`: lo que la interfaz sabe del sistema: el puente y el archivo de proyecto.
- `src/core`: el proyecto como datos inmutables, las operaciones de línea de tiempo, keyframes, máscaras, color, subtítulos y el historial de deshacer. Sin dependencias del entorno y con tests.
- `src/core/magic` y `src/magic`: Magic Edit. Lo primero es la lógica (qué se oye y se ve, qué se le pregunta al proveedor, cómo su respuesta se vuelve secuencias); lo segundo la conecta con los archivos y con el proveedor elegido.
- `src/commands`: todo lo que un agente puede hacer, como comandos sobre el mismo núcleo que usa la interfaz.
- `src/media`: abre archivos con [Mediabunny](https://mediabunny.dev), descodifica con WebCodecs (el chip de vídeo del equipo), programa el audio y prepara el que se transcribe.
- `src/render`: compositor en WebGL2. Cada clip se dibuja en su propia superficie (proyección, color, máscaras) y se funde con lo que hay debajo; las secuencias anidadas se dibujan igual, una dentro de otra.
- `src/playback`: el reloj es el del audio, y la imagen lo sigue.
- `src/export`: vuelve a renderizar la secuencia fotograma a fotograma con el mismo compositor, así que lo exportado coincide con lo que se ve.
- `src/ui`: paneles en TypeScript sin framework.

## Regla de desarrollo

Cada cambio de funcionalidad debe verse reflejado en el MCP: añadir, editar y borrar. Una entidad nueva del proyecto no está terminada sin sus comandos `_add`, `_edit` y `_delete`, y un campo nuevo sin su argumento en el `_edit` correspondiente. `npm test` falla si falta alguno. El detalle está en `AGENTS.md`.

## Pruebas

Las de la lógica (línea de tiempo, keyframes, color, subtítulos, comandos de agente, descarga verificada, actualizaciones, servidor MCP):

```bash
npm test
```

Las de la app real. Abre la app, importa los clips de ejemplo, monta, compone, guarda, exporta, la cierra y la vuelve a abrir, mueve los archivos de sitio, conecta un agente por MCP que monta y exporta una secuencia, y comprueba el resultado en disco. Necesita los clips de ejemplo y ffmpeg:

```bash
npm run test:app
```

La de la actualización. Empaqueta dos versiones de la app, publica la nueva en un servidor local y comprueba que la instalada avisa, rechaza una descarga manipulada, instala la buena, se reinicia y limpia. Tarda unos dos minutos:

```bash
npm run test:update
```

Las mismas pruebas contra la app ya empaquetada:

```bash
SECOND_SHOT_APP="$PWD/release/mac-arm64/Second Shot.app/Contents/MacOS/Second Shot" node tests/app.e2e.mjs
```

## Licencia

[MIT](LICENSE). Puedes usarlo, cambiarlo y repartirlo, también con fines comerciales, mientras conserves el aviso de autoría.
