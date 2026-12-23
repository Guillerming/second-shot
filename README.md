# Second Shot

Editor de vídeo en el navegador con el reencuadre 360 dentro de la propia línea de tiempo. Un clip 360 y uno normal conviven en la misma secuencia: giras la cámara virtual arrastrando en el monitor, animas el encuadre con keyframes y exportas a MP4, sin pasar antes por otro programa.

Todo ocurre en tu equipo. Los archivos no se suben a ningún sitio.

## Arrancar

Hace falta Node 22 y Chrome o Edge recientes.

```bash
npm install
```

```bash
npm run dev
```

Abre http://localhost:5360.

Para probar sin material propio, genera cuatro clips sintéticos (necesita ffmpeg) y pulsa «Cargar clips de ejemplo» en el panel de medios:

```bash
npm run samples
```

## Qué hace hoy

Medios
- Importa MP4, MOV, MKV, WebM y `.insv`, además de MP3, WAV, M4A, OGG y FLAC, arrastrando o con el selector.
- Respeta la rotación de los vídeos de móvil.
- Detecta si un vídeo es 360 por su forma (2:1) y deja corregirlo a mano en el inspector.
- Guarda el proyecto solo en el navegador y vuelve a conectar los archivos al reabrir.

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
| + − | Zoom de la línea de tiempo (o ⌘ + rueda) |

En el monitor: arrastrar gira la vista 360 o mueve un clip normal, la rueda cambia el zoom o la escala, y Alt + arrastrar nivela el horizonte.

## Límites conocidos

- **`.insv` sin coser:** une las dos lentes con un modelo de ojo de pez genérico y sin estabilizar. Está probado con un archivo sintético, no con material real de una cámara. Lo fiable hoy es exportar la esfera completa desde Insta360 Studio y reencuadrar aquí.
- **Sin proxies:** el material 8K se descodifica a tamaño completo y puede ir a tirones al moverse por la línea de tiempo.
- **HDR:** los clips HDR del iPhone se muestran con la conversión por defecto del navegador, sin ajuste propio.
- **Sin ProRes:** el navegador no lo descodifica.
- **Sin títulos, transiciones entre clips ni cambios de velocidad.**

## Cómo está hecho

- `src/core`: el proyecto como datos inmutables, las operaciones de línea de tiempo, los keyframes y el historial de deshacer. Sin dependencias del navegador y con tests.
- `src/media`: abre archivos con [Mediabunny](https://mediabunny.dev), descodifica con WebCodecs (el chip de vídeo del equipo) y programa el audio.
- `src/render`: compositor en WebGL2. Un único shader recorre cada píxel de salida hacia atrás hasta el píxel de origen, sea un clip plano o una esfera.
- `src/playback`: el reloj es el del audio, y la imagen lo sigue.
- `src/export`: vuelve a renderizar la secuencia fotograma a fotograma con el mismo compositor, así que lo exportado coincide con lo que se ve.
- `src/ui`: paneles en TypeScript sin framework.

```bash
npm test
```

```bash
npm run build
```
