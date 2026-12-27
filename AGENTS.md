# Second Shot: reglas para quien toque el código

Editor de vídeo de escritorio (Electron, TypeScript sin framework). El README explica qué hace y cómo está organizado.

## La regla del MCP

Cada cambio de funcionalidad debe verse reflejado en el MCP: añadir, editar y borrar.

El MCP es el servidor por el que un agente de IA maneja la app. Sus herramientas son los comandos de `src/commands/`, que trabajan sobre el mismo núcleo (`src/core`) que la interfaz. La regla, en concreto:

- Una entidad nueva del proyecto (algo que se crea, se cambia y se quita: hoy secuencia, pista, clip, keyframe, máscara, medio, cámara, LUT y subtítulo) lleva sus tres comandos: `<entidad>_add`, `<entidad>_edit` y `<entidad>_delete`. Se apunta en `ENTITIES`, en `src/commands/index.ts`.
- Un campo nuevo en una entidad que ya existe (una propiedad de clip, un ajuste de máscara, una opción de pista) lleva su argumento en el `_edit` de esa entidad.
- Una acción nueva de la interfaz que no sea crear, cambiar o quitar (cortar, anidar, exportar, transcribir) lleva su comando con nombre `<entidad>_<acción>`.
- La lógica va en `src/core` y la usan los dos lados, la interfaz y el comando. No se escribe dos veces.
- Cada comando y cada argumento lleva su descripción, en inglés: es lo único que el agente lee para saber usarlo.

Cómo se comprueba:

```bash
npm test
```

`src/commands/commands.test.ts` falla si a una entidad le falta alguno de los tres comandos, si un campo del modelo no está en su `_edit`, o si falta una descripción. También compara los comandos con `electron/mcp/tools.json`, la lista que el agente lee con la app cerrada. Tras cambiar un comando, esa lista se regenera así y se sube con el cambio:

```bash
npm run mcp:tools
```

`npm run test:app` conecta un agente de verdad a la app y monta una secuencia con él. Si el cambio toca algo que el agente usa ahí, hay que pasarla.

## Otras reglas

- El proyecto es inmutable: las funciones de `src/core` devuelven un proyecto nuevo. Un cambio del usuario es un `store.commit`, que es un paso de deshacer.
- La interfaz está en español; el código, sus comentarios y las descripciones del MCP, en inglés.
- La plataforma es Electron y la interfaz no usa frameworks. No se cambia sin hablarlo antes.
- `npm run dev` levanta todo el entorno con un solo comando.
- Los modelos de Whisper no van dentro de la app ni se descargan sin que el usuario lo pida. Si cambia la lista, se regenera con `node scripts/whisper-manifest.mjs`.
