# Second Shot

Editor de vídeo de escritorio (Mac) con el reencuadre 360 dentro de la propia línea de tiempo. Un clip 360 y uno normal conviven en la misma secuencia: giras la cámara virtual arrastrando en el monitor, animas el encuadre con keyframes y exportas a MP4, sin pasar antes por otro programa.

Todo ocurre en tu equipo. Los vídeos se usan desde donde están, sin copiarlos ni subirlos a ningún sitio.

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

Deja en `release/` la app (`mac-arm64/Second Shot.app`) y un instalador `.dmg`, para Mac con chip de Apple. En el Mac donde se construye abre sin avisos.

La app va firmada solo en local, sin cuenta de desarrollador de Apple. Si el `.dmg` llega a otro Mac por internet, macOS la bloquea la primera vez: hay que ir a Ajustes del Sistema, Privacidad y seguridad, y pulsar «Abrir igualmente».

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
- Importa MP4, MOV, MKV, WebM y `.insv`, además de MP3, WAV, M4A, OGG y FLAC, arrastrando o con el selector.
- Respeta la rotación de los vídeos de móvil.
- Detecta si un vídeo es 360 por su forma (2:1) y deja corregirlo a mano en el inspector.
- Trabaja con las rutas reales de los archivos, sin permisos que renovar.

Línea de tiempo
- Varias pistas de vídeo y de audio.
- Mover, recortar, cortar (S), eliminar y eliminar cerrando el hueco.
- Imán a los bordes de otros clips y al cursor.
- Deshacer y rehacer.

360
- Giro, inclinación, alabeo y campo de visión por clip.
- Lente normal o gran angular (estereográfica), que llega hasta el efecto «planeta».
- Keyframes con interpolación suave en cualquier propiedad.
- Lectura directa de 360 de dos lentes sin coser. Experimental: ver límites.

Imagen y sonido
- Posición, escala, rotación y opacidad para clips normales.
- Exposición, contraste, saturación y temperatura.
- Volumen, silencio y fundidos de entrada y salida, que afectan a imagen y audio.

Exportación
- MP4 con H.264 y AAC al tamaño y los fotogramas de la secuencia.
- Formatos horizontales, vertical 1080 × 1920, cuadrado o a medida.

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

En el monitor: arrastrar gira la vista 360 o mueve un clip normal, la rueda cambia el zoom o la escala, y Alt + arrastrar nivela el horizonte.

## Límites conocidos

- **`.insv` sin coser:** une las dos lentes con un modelo de ojo de pez genérico y sin estabilizar. Está probado con un archivo sintético, no con material real de una cámara. Lo fiable hoy es exportar la esfera completa desde Insta360 Studio y reencuadrar aquí.
- **Sin proxies:** el material se descodifica a tamaño completo. Ver «Rendimiento».
- **HDR:** los clips HDR del iPhone se muestran con la conversión por defecto del motor, sin ajuste propio.
- **Sin ProRes:** el motor de la app no lo descodifica. Es lo primero que resolvería llamar a FFmpeg desde la app.
- **Solo Mac con chip de Apple** en el instalador. El código no tiene nada específico de Mac salvo el empaquetado.
- **Sin títulos, transiciones entre clips ni cambios de velocidad.**

## Rendimiento

Medido el 2026-12-23 en un MacBook con M1 Pro y 16 GB, con clips sintéticos de 10 segundos en HEVC:

| Clip | Reproducción | Saltar a otro punto | Exportar 10 s a 1080p |
|---|---|---|---|
| 360 de dos lentes, 2 × 3840 × 3840 a 30 fps (formato 8K de la X4) | tiempo real, sin fotogramas perdidos | 10 a 110 ms | 4 s |
| 360 ya cosido, 7680 × 3840 a 30 fps | tiempo real | 75 a 120 ms | 3,6 s |
| 4K a 60 fps y 10 bits (como un iPhone) | tiempo real | 35 a 50 ms | 3,1 s |

La descodificación y la codificación las hace el chip de vídeo del Mac, y cada fotograma llega a la tarjeta gráfica sin copias (0,16 ms por fotograma). La app ocupa unos 700 MB de memoria con un clip 8K abierto.

Lo que estas cifras no cubren: archivos reales de cámara (más bitrate y otra estructura interna), clips de muchos minutos, y varias capas 8K a la vez.

## Cómo está hecho

- `electron/`: la ventana, el menú y los diálogos del sistema (`main.mjs`), y el puente que da a la interfaz acceso al disco (`preload.cjs`). La lectura y la escritura de vídeo ocurren en el propio proceso de la interfaz, sin viajes entre procesos.
- `src/platform`: lo que la interfaz sabe del sistema: el puente y el archivo de proyecto.
- `src/core`: el proyecto como datos inmutables, las operaciones de línea de tiempo, los keyframes y el historial de deshacer. Sin dependencias del entorno y con tests.
- `src/media`: abre archivos con [Mediabunny](https://mediabunny.dev), descodifica con WebCodecs (el chip de vídeo del equipo) y programa el audio.
- `src/render`: compositor en WebGL2. Un único shader recorre cada píxel de salida hacia atrás hasta el píxel de origen, sea un clip plano o una esfera.
- `src/playback`: el reloj es el del audio, y la imagen lo sigue.
- `src/export`: vuelve a renderizar la secuencia fotograma a fotograma con el mismo compositor, así que lo exportado coincide con lo que se ve.
- `src/ui`: paneles en TypeScript sin framework.

## Pruebas

Las de la lógica (línea de tiempo, keyframes, descodificación):

```bash
npm test
```

Las de la app real. Abre la app, importa los clips de ejemplo, monta, guarda, exporta, la cierra y la vuelve a abrir, mueve los archivos de sitio y comprueba el resultado en disco. Necesita los clips de ejemplo y ffmpeg:

```bash
npm run test:app
```
