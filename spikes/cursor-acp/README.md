# Spike: Cursor ACP

Cliente Node sin dependencias que controla Cursor Agent por `agent acp` (JSON-RPC 2.0, un mensaje por línea, stdin/stdout).

Los resultados medidos están en [`docs/TECHNICAL_SPIKE.md`](../../docs/TECHNICAL_SPIKE.md). Este directorio es el arnés del spike. El adaptador que usa DeskPet está en `src/providers/cursor/`.

## Requisitos

- Node.js 22 o superior.
- Cursor CLI ya instalado y autenticado con `agent login`.
- No hace falta `npm install`, API key ni `package.json`.

Comprobar sin abrir el navegador:

```powershell
agent --version
agent status
```

Si `agent status` no muestra una sesión iniciada, el login oficial es `agent login`. Este cliente no lee ni guarda tokens. Si `cursor_login` llega como método `terminal`, no llama a `authenticate`: hay que completar `agent login` aparte.

## Cómo se lanza el agente

El cliente ejecuta `agent acp` con argv explícito y `shell: false`.

En Windows nativo el comando `agent` es un wrapper `.cmd`/`.ps1`. Node no puede ejecutarlo sin shell, así que el cliente resuelve el mismo `node.exe` e `index.js` que usa el wrapper oficial, dentro de `%LOCALAPPDATA%\cursor-agent\versions\`. No instala nada.

En macOS/Linux el cliente busca el binario `agent` en `PATH` y lo ejecuta con el argumento `acp`. Esa ruta no se probó en esta máquina.

## Comandos

Ejecutar desde la raíz del repositorio.

```powershell
node .\spikes\cursor-acp\index.mjs self-check
node .\spikes\cursor-acp\index.mjs discover
node .\spikes\cursor-acp\index.mjs prompt --text-file .\prompt.txt
node .\spikes\cursor-acp\index.mjs prompt --text-file .\prompt.txt --allow-git-status-once
node .\spikes\cursor-acp\index.mjs load --session-id <SESSION_ID> --text-file .\prompt.txt
node .\spikes\cursor-acp\index.mjs prompt --text-file .\prompt.txt --cancel-after-updates 3
```

`--cwd` por defecto es el directorio actual y tiene que ser absoluto en el protocolo; el cliente lo resuelve. La sesión se crea con `mcpServers: []`.

## Permisos

La política por defecto responde `reject-once` a `session/request_permission`.

`--allow-git-status-once` autoriza una sola vez, con la opción `allow_once`, únicamente si un campo de comando explícito es exactamente `git status --short`. Ese campo tiene que venir en el permiso (`rawInput`, `command` o `args`) o en el `tool_call` previo con el mismo id. Un título, por sí solo, no autoriza. Si el comando real no se puede verificar, el pedido se rechaza. No selecciona `allow-always`. Argumentos extra u operadores de shell se rechazan.

Las lecturas y búsquedas de archivos observadas en este spike no pasaron por `session/request_permission`. Rechazar permisos no las bloquea. Ver el informe.

## Salida

Estados normalizados en stdout: `working`, `waiting_for_permission`, `done`, `cancelled`, `error`.

`DELTA` es texto incremental de `agent_message_chunk` antes de la respuesta final de `session/prompt`. `SESSION_ID` es el identificador para `load`. No se imprimen tokens; el cliente enmascara patrones de credenciales y correos si aparecen en logs.

El proceso hijo no termina solo al cerrar stdin. El cliente espera 5 segundos y luego envía `SIGTERM`.

## Códigos de salida

- `0`: discover correcto, turno `end_turn`, o cancelación pedida que terminó en `stopReason=cancelled`.
- `1`: error de protocolo, texto esperado ausente, o cancelación que no devolvió `cancelled`.
- `2`: timeout.
