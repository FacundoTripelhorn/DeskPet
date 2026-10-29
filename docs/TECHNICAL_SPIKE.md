# DeskPet — spike técnico Cursor ACP

Este informe es el registro histórico del **2026-10-14**. El hito actual es el primer companion de escritorio: Electron reutiliza `src/providers/cursor/` y no vuelve a implementar ACP. Las etiquetas de abajo no cambian por ese hito.

Fecha de consulta y ejecución: **2026-10-14**.

Cursor ACP es viable como primera integración de DeskPet. El registro de este archivo es histórico, del **2026-10-14**. En esta máquina Windows, un proceso externo autenticado con el login oficial de Cursor CLI creó sesiones, recibió texto incremental, aprobó una sola vez un `git status --short` con el flag de aquel cliente `--allow-git-status-once`, canceló un turno y recuperó la misma sesión con `session/load` después de matar el proceso.

Esa aprobación automática ya no está habilitada. El cliente actual no acepta `--allow-git-status-once` y `CursorAdapter` rechaza los permisos de shell. La aprobación manual interactiva es una capacidad pendiente del MVP: el adaptador no la implementa.

## Entorno

| Dato | Valor |
| --- | --- |
| OS | Microsoft Windows NT 10.0.26200.0 |
| Arquitectura | AMD64 |
| Node.js | v22.23.1 |
| Cursor CLI | `agent` 2026.09.15-d2fe57e |
| Binario ACP resuelto | `%LOCALAPPDATA%\cursor-agent\versions\2026.09.15-d2fe57e\node.exe` + `index.js` |
| Claude Code | 2.1.206, solo inventario, no se usó |
| Codex CLI | no instalado |
| Grok CLI | no instalado |

`agent status` informó una cuenta de Cursor ya autenticada. El correo no se copia en este informe. No se usó `CURSOR_API_KEY`, `--api-key` ni `--force`.

`git status --short` antes de crear archivos del spike: árbol limpio. Después de las pruebas, el único cambio del repositorio fue el directorio no rastreado `spikes/` y, al cerrar el informe, este archivo. Ningún archivo ya rastreado fue modificado.

## Documentación oficial consultada

- [Cursor CLI ACP](https://cursor.com/docs/cli/acp) — 2026-10-14
- [Instalación de Cursor CLI](https://cursor.com/docs/cli/installation) — 2026-10-14
- [Autenticación](https://cursor.com/docs/cli/reference/authentication) — 2026-10-14
- [Parámetros del CLI](https://cursor.com/docs/cli/reference/parameters) — 2026-10-14
- [Uso del agente en CLI](https://cursor.com/docs/cli/using) — 2026-10-14
- [ACP v1 overview](https://agentclientprotocol.com/protocol/v1/overview) — 2026-10-14
- [Initialization](https://agentclientprotocol.com/protocol/v1/initialization) — 2026-10-14
- [Authentication](https://agentclientprotocol.com/protocol/v1/authentication) — 2026-10-14
- [Session setup](https://agentclientprotocol.com/protocol/v1/session-setup) — 2026-10-14
- [Prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn) — 2026-10-14
- [Cancellation](https://agentclientprotocol.com/protocol/v1/cancellation) — 2026-10-14
- [Tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls) — 2026-10-14
- [Schema v1](https://agentclientprotocol.com/protocol/v1/schema) — 2026-10-14

El ejemplo oficial de Cursor usa `protocolVersion: 1`. Esta instalación respondió `1`. No se probó ACP v2.

## Cómo reproducir

Los comandos de este bloque son los de la corrida histórica del 2026-10-14, con la cuenta ya autenticada. `--allow-git-status-once` pertenecía a ese cliente. El cliente actual no acepta ese argumento.

```powershell
node .\spikes\cursor-acp\index.mjs discover
node .\spikes\cursor-acp\index.mjs prompt --text-file <prompt.txt>
node .\spikes\cursor-acp\index.mjs prompt --text-file <prompt.txt> --allow-git-status-once
node .\spikes\cursor-acp\index.mjs load --session-id <SESSION_ID> --text-file <prompt.txt>
node .\spikes\cursor-acp\index.mjs prompt --text-file <prompt.txt> --cancel-after-updates 3
```

El cliente no tiene dependencias externas. Los prompts de prueba se escribieron fuera del repositorio, en el directorio temporal del usuario.

## Transporte y proceso hijo

**CONFIRMED BY EXECUTION.** `agent acp` habla JSON-RPC 2.0 delimitado por saltos de línea. El cliente escribe en stdin y lee stdout. En estas corridas stderr no emitió líneas.

En Windows el lanzamiento fue sin shell:

```text
node.exe <version>\index.js acp
```

Eso equivale al wrapper oficial `agent.cmd` / `agent.ps1`, que también termina invocando ese par. `spawn("agent.cmd")` con `shell: false` no es viable: Node no ejecuta `.cmd` sin shell.

El proceso no salió al cerrar stdin. En todas las corridas el cliente esperó 5 segundos y envió `SIGTERM`. El turno ya había respondido antes de esa espera. Cerrar DeskPet tiene que matar el hijo de forma explícita; no alcanza con cerrar el pipe.

Se fijó `CURSOR_INVOKED_AS=agent` solo si no estaba definido, igual que el wrapper, y `NODE_COMPILE_CACHE` en Windows si faltaba. No se modificó la autenticación guardada por Cursor.

## Capacidades

### Inicialización — CONFIRMED BY EXECUTION

`initialize` con `protocolVersion: 1`, filesystem del cliente desactivado y terminal del cliente desactivado. Respuesta estable:

```json
{
  "protocolVersion": 1,
  "agentInfo": {},
  "agentCapabilities": {
    "loadSession": true,
    "mcpCapabilities": { "http": true, "sse": true },
    "promptCapabilities": { "audio": false, "embeddedContext": false, "image": true },
    "sessionCapabilities": { "list": {} }
  },
  "authMethods": [
    {
      "id": "cursor_login",
      "name": "Cursor Login",
      "description": "Authenticate using existing Cursor login credentials. Run 'agent login' first if not logged in."
    }
  ]
}
```

`agentInfo` llegó vacío. No aparecieron `sessionCapabilities.resume` ni `sessionCapabilities.close`.

### Autenticación — CONFIRMED BY EXECUTION para la sesión ya iniciada

`authenticate` con `{ "methodId": "cursor_login" }` devolvió `{}`. El método anunciado no era de tipo `terminal`, así que el flujo por protocolo corresponde.

**NOT VERIFIED:** login con navegador, cuenta deslogueada, `--api-key` y `logout`. No se leyeron ni almacenaron tokens.

### `session/new` — CONFIRMED BY EXECUTION

Parámetros enviados: `cwd` absoluto del repositorio y `mcpServers: []`. La respuesta incluyó `sessionId`, modo actual `agent` y modos disponibles `agent`, `plan` y `ask`, más un catálogo de modelos con `currentModelId` `default[]`. El catálogo completo no se reproduce aquí.

Ejemplos de id obtenidos: `83ff0d17-8197-4894-9d7f-6f4192ea82bd`, `332814b3-374c-459f-b607-adb4ba439980`, `1a698525-4b4e-431a-a725-a5ebc0ab2498`, `7a50fe5e-05b4-401d-ba2c-23d21d37451c`.

**NOT VERIFIED:** `session/set_mode`. Los modos se anuncian, pero este cliente no llamó al método.

### Streaming — CONFIRMED BY EXECUTION

Prompt:

> Read README.md only. Do not modify any files. Briefly summarize what DeskPet is and finish with exactly DESKPET_CURSOR_STREAM_OK.

Sesión `83ff0d17-8197-4894-9d7f-6f4192ea82bd`.

- 113 `session/update` antes del resultado.
- El primer `agent_message_chunk` llegó a los 5181 ms.
- `session/prompt` respondió a los 22597 ms con `stopReason=end_turn`.
- El texto final contenía el resumen de DeskPet y la línea `DESKPET_CURSOR_STREAM_OK`.
- Hubo un `tool_call` `kind=read` de `README.md` que pasó `pending` → `in_progress` → `completed` sin `session/request_permission`.
- `git status --short` después: solo `?? spikes/`.

Los deltas llegaron como fragmentos (`"Desk"`, `"Pet"`, `"DES"`, `"K"`, `"PET"`, …) antes de `PROMPT_RESULT`.

### Permisos — CONFIRMED BY EXECUTION para shell; lecturas sin pedido

Registro histórico del 2026-10-14. El cliente de esa fecha respondió `allow-once` una vez. El adaptador actual no aprueba `git status --short` automáticamente.

Prompt:

> Run `git status --short` and tell me whether the repository is clean. Do not modify any files.

El agente emitió `session/request_permission` para un tool call `kind=execute`, título `` `git status --short` ``. Opciones reales:

| optionId | kind |
| --- | --- |
| `allow-once` | `allow_once` |
| `allow-always` | `allow_always` |
| `reject-once` | `reject_once` |

El objeto del permiso trae `toolCallId`, `title`, `kind`, `status` y `content`. No trae `rawInput`. El comando exacto sí viene en el `tool_call` previo: `{"command":"git status --short"}`. El `toolCallId` observado concatena un id `call-...` y un id `fc_...` con un salto de línea en el medio.

Dos corridas rechazaron con `reject-once` porque el cliente trataba los backticks de Markdown del título como un operador de shell. El agente informó que el comando no se ejecutó. Eso confirma el rechazo, no la aprobación.

Tras ajustar el criterio al payload real, la corrida `332814b3-374c-459f-b607-adb4ba439980` respondió `allow-once` una sola vez. No se eligió `allow-always`. El agente reportó:

```text
?? spikes/
```

Eso coincidía con el árbol. `stopReason=end_turn`. No hubo una segunda aprobación.

**Hallazgo de seguridad, CONFIRMED BY EXECUTION:** leer `README.md` y, en la prueba de cancelación, leer `C:\Users\FacundoTripelhorn\.claude\skills\graphify\SKILL.md` y buscar `**/*` no generaron `session/request_permission`. Esas herramientas corren del lado del agente. Anunciar `fs.readTextFile: false` en el cliente no las impide. Un adaptador de DeskPet no puede asumir que toda acción sensible llega como permiso.

El `in_progress` del shell llegó antes que el request de permiso. El resultado útil del comando llegó después de `allow-once`. No se observó salida de `git status` antes de aprobar.

### `session/load` — CONFIRMED BY EXECUTION

`loadSession: true` en `initialize`. No se usó `session/resume` porque no está anunciado.

Primer proceso, sesión `1a698525-4b4e-431a-a725-a5ebc0ab2498`:

> Remember this marker for this session: DINOSAURIO-IS-ALL-BLOND. Reply only OK.

Respuesta del agente: `OK`. `stopReason=end_turn`. El proceso se cerró con `SIGTERM`.

Segundo proceso, `session/load` con el mismo id, `cwd` del repositorio y `mcpServers: []`. Antes de responder, el agente reemitió `user_message_chunk` y `agent_message_chunk` con `OK`. Después se envió:

> What marker did I ask you to remember?

Respuesta, en deltas y luego completa: `DINOSAURIO-IS-ALL-BLOND`. `stopReason=end_turn`. El cliente no inyectó el marcador en el segundo prompt.

### `session/resume` — NOT SUPPORTED

`agentCapabilities.sessionCapabilities` solo anunció `list`. La especificación prohíbe llamar `session/resume` si `sessionCapabilities.resume` no está. No se llamó y no se simuló.

### `session/list` y `session/close` — list anunciado; list parcialmente verificado (2026-10-27)

Probe script: `scripts/probe-session-list.mjs` against installed CLI `2026.09.15-d2fe57e` (`%LOCALAPPDATA%\cursor-agent`). Default stdout is redacted (no absolute cwd, session ids, titles, auth method ids, raw stderr, unknown notify names, or raw RPC messages/codes); see `scripts/probe-session-list-sanitize.mjs`.

- `initialize` advertised `sessionCapabilities.list: {}` and `loadSession: true`. **CONFIRMED BY EXECUTION.**
- Unauthenticated `session/list` returned JSON-RPC `-32000 Authentication required`. The method exists and is auth-gated. **CONFIRMED BY EXECUTION.**
- This probe environment reported `agent status` → **Not logged in**, so a populated `sessions` array, `cwd` filtering with real rows, pagination (`nextCursor`), DeskPet-created discoverability, and Cursor IDE session discoverability were **NOT VERIFIED** live.
- DeskPet therefore exposes capability-gated `CursorAdapter.listSessions` for honest discovery; it does **not** merge provider rows into History or claim IDE sessions appear. Local History + `session/load` Continuity remain the verified conversation path.
- Listing uses a soft request timeout (`terminateOnTimeout: false`): a stalled `session/list` rejects without killing the shared ACP child, so a later `send`/`resumeSession` on that process is not aborted by discovery.
- `session/close`: capacidad ausente. **NOT SUPPORTED** como método anunciado. No se llamó.

### Cancelación — CONFIRMED BY EXECUTION

Prompt:

> Inspect the repository structure and prepare a detailed architecture analysis. Do not modify files.

Sesión `7a50fe5e-05b4-401d-ba2c-23d21d37451c`. Tras 3 `session/update` (`session_info_update`, `available_commands_update`, `agent_thought_chunk`) el cliente envió la notificación:

```json
{ "jsonrpc": "2.0", "method": "session/cancel", "params": { "sessionId": "7a50fe5e-05b4-401d-ba2c-23d21d37451c" } }
```

Después todavía llegaron deltas y tools. La especificación lo permite hasta la respuesta del prompt. `session/prompt` respondió `stopReason=cancelled` a los 4518 ms. El cliente pasó a estado `cancelled` y salió con código 0. `git status --short` siguió mostrando solo `?? spikes/`.

No se envió otro prompt en el mismo proceso después de cancelar. Reutilizar el proceso tras una cancelación queda **NOT VERIFIED**. `$/cancel_request` no se usó: **NOT VERIFIED**.

### Steering a mitad de turno — NOT VERIFIED

No se envió un segundo `session/prompt` mientras otro seguía abierto. DeskPet no debe prometer steering. Hasta probarlo, las instrucciones nuevas se encolan.

### MCP, imagen, audio — anunciados, no ejercitados

- HTTP y SSE de MCP: anunciados. **NOT VERIFIED**. No se pasó ningún servidor. Este repositorio no tiene `.cursor/mcp.json`.
- Imágenes en el prompt: anunciado `image: true`. **NOT VERIFIED**.
- Audio y contexto embebido: anunciados en `false`. No se enviaron. Tratarlos como no disponibles hasta que una versión los anuncie.

### Extensiones Cursor — CONFIRMED BY DOCS, NOT VERIFIED en ejecución

La documentación de Cursor define `cursor/ask_question`, `cursor/create_plan`, `cursor/update_todos`, `cursor/task` y `cursor/generate_image`. El cliente responde a las dos bloqueantes con `skipped` y `rejected` respectivamente, para no colgarse. Ninguna apareció en estas pruebas.

## Diferencias Windows / macOS / Linux

**CONFIRMED BY DOCS** y, en Windows, **CONFIRMED BY EXECUTION**:

- macOS, Linux y WSL se instalan con `curl https://cursor.com/install -fsS | bash`. El binario documentado queda en `~/.local/bin/agent`.
- Windows nativo se instala con `irm 'https://cursor.com/install?win32=true' | iex`. En esta máquina el comando es `%LOCALAPPDATA%\cursor-agent\agent.cmd`.
- El protocolo ACP documentado es el mismo: stdio y JSON-RPC. No hay una variante Windows del protocolo en la documentación consultada.
- El cliente de macOS/Linux no se ejecutó aquí. Esa rama queda **NOT VERIFIED**.

## Seguridad y cuenta

- Autenticación delegada a Cursor CLI. Este repositorio no guarda tokens.
- En la corrida del 2026-10-14: sin `--force`, sin aprobación global y sin `allow-always`. La única aprobación automática de aquel cliente era `git status --short`, una vez, y solo con `--allow-git-status-once`.
- Comportamiento actual: ese flag se eliminó. No hay aprobación automática de `git status --short`. `CursorAdapter` rechaza el permiso de shell. La aprobación manual interactiva no está implementada; queda pendiente para el MVP.
- Lecturas y búsquedas del agente no pidieron permiso, e incluyeron una ruta fuera del repositorio durante la cancelación. El cwd de la sesión no fue una frontera efectiva para esas tools.
- `.cursorignore` no se trató como límite de seguridad.
- No se consultó cuota ni plan. Las llamadas consumen la cuenta de Cursor ya autenticada. No se puede afirmar que toda cuenta tenga ACP ilimitado o incluido.
- El hijo sobrevive al EOF de stdin. Hay que terminarlo para no dejar agentes vivos.
- No se probó el comportamiento con la cuenta deslogueada ni con límite de uso agotado.

## Propuesta de `CursorAdapter`

La interfaz de abajo es la que implementa `src/providers/cursor/adapter.mjs`. La UI futura no debe leer JSON-RPC de Cursor.

```ts
interface AgentAdapter {
  discover(): Promise<AdapterCapabilities>;
  getAuthStatus(): Promise<{ authenticated: boolean; method: "cursor_login" | null }>;
  createSession(input: { cwd: string }): Promise<{ sessionId: string }>;
  resumeSession(input: { cwd: string; sessionId: string }): Promise<void>;
  send(input: { sessionId: string; text: string }): Promise<{ stopReason: string }>;
  cancel(sessionId: string): Promise<void>;
  events: AsyncIterable<NormalizedSessionEvent>;
  dispose(): Promise<void>;
}

interface AdapterCapabilities {
  streaming: boolean;
  resume: boolean;
  cancellation: boolean;
  steering: boolean;
  permissions: boolean;
  toolEvents: boolean;
}
```

Para el Cursor medido el 2026-10-14:

| Flag | Valor para Cursor | Motivo |
| --- | --- | --- |
| `streaming` | `true` | Deltas de `agent_message_chunk` antes de `end_turn` |
| `resume` | `true` | Solo `session/load`. No hay `session/resume` |
| `cancellation` | `true` | `session/cancel` terminó en `stopReason=cancelled` |
| `steering` | `false` | No verificado. Encolar |
| `permissions` | `true` | Hay `session/request_permission`, hoy visto en shell. No cubre read/search |
| `toolEvents` | `true` | `tool_call` y `tool_call_update` |

`resumeSession` llama `session/load` y trata el replay como historial, no como un turno nuevo. `send` durante un turno activo se encola. `cancel` manda `session/cancel` y responde `cancelled` a permisos todavía abiertos. `dispose` cierra stdin y, si el proceso sigue vivo, lo termina.

Eventos normalizados ya usados por el spike, a mapear más adelante a la mascota: `working`, `waiting_for_permission`, `done`, `cancelled`, `error`. Los `tool_call` de lectura pueden ocurrir en `working` sin pasar por `waiting_for_permission`.

No hace falta otro adaptador para dar este paso.

## Siguiente paso

El adaptador medido quedó en `src/providers/cursor/adapter.mjs`, con la cola en `src/session/turn-queue.mjs`. `discover` real del 2026-10-14 devolvió `resume: true`, `steering: false` y autenticación `cursor_login`. Los tests de protocolo simulado están en `src/providers/cursor/adapter.test.mjs` y no sustituyen las pruebas de ejecución de este informe.

El companion de escritorio ya usa ese adaptador desde el proceso principal de Electron. No hay otro proveedor, ni SQLite, ni aprobación interactiva. La transparencia de la ventana, el arrastre y un login real de Cursor siguen pendientes de comprobación en Windows. Este archivo no se reescribe con esos resultados.

---

## Concurrent sessions probe (Issue #30 Phase 2)

Architecture reference: [CONCURRENT_SESSIONS_ARCHITECTURE.md](CONCURRENT_SESSIONS_ARCHITECTURE.md) (PR #50). This section answers open questions Q1–Q7 with a standalone diagnostic. It does **not** implement `SessionManager`, `ConversationRuntime`, concurrent UI, or any production behavior change. Nothing in `src/` imports the probe.

### Probe script

| Item | Value |
| --- | --- |
| Script | `scripts/probe-concurrent-sessions.mjs` |
| Client helper | `scripts/probe-concurrent-client.mjs` |
| Sanitizer and pure verdict logic | `scripts/probe-concurrent-sanitize.mjs` (reuses `probe-session-list-sanitize.mjs`) |
| Deterministic tests | `scripts/probe-concurrent-sessions.test.mjs` (fake ACP; no Cursor auth, no live usage) |
| CLI under test | `agent` 2026.09.15-d2fe57e |

```powershell
# Harmless: launch resolution + instructions only. No ACP spawn. No prompts. No usage.
node .\scripts\probe-concurrent-sessions.mjs --check-env

# Live: requires explicit approval. Consumes Cursor usage (7 short prompts).
node .\scripts\probe-concurrent-sessions.mjs --live --i-approve-cursor-usage
```

What the live mode does, in order:

1. Spawns **A** in temp folder `a`, initializes it, then **B** in temp folder `b`. Authenticates both at the same time (`cursor_login`), then `session/new` on each with the production shape `{ cwd, mcpServers: [] }`.
2. **Q2:** sends "count to 30" to A and, 50 ms later, to B. Records submit, first provider progress, last progress and completion for each.
3. **Q3:** sends "count to 300" to both. Once both have streamed progress, sends `session/cancel` for A's probe-created session only. Waits for both turns, then sends "reply READY" to B.
4. **Q4 discovery:** `session/list` on A (only if advertised), following `nextCursor` for at most 10 pages and stopping on a repeating cursor. The returned ids are compared in memory with the two probe session ids; only booleans and counts are printed.
5. **Q5:** closes stdin of A and B, waits 5 s, then terminates only those child handles (`child.kill()`, then `SIGKILL` after 3 s).
6. **Q4 restoration:** spawns fresh processes **C** (folder `a`) and **D** (folder `b`) only after the disposal results of **both** A and B report that the process actually exited, so no session ever has two live owners. If either original survives stdin EOF, `child.kill()` and `SIGKILL`, restoration is skipped entirely (no C or D, no `session/load`): Q4 is Inconclusive (`restore-skipped-original-process-still-alive`), Q5 is Failed, and the run is NO-GO. Each loads its original session with the production shape `{ cwd, mcpServers: [], sessionId }`, counts replayed history events, and answers "reply READY". C and D are then closed like A and B.

Safety guarantees:

- Client filesystem write and terminal capabilities are off. `session/request_permission` is always answered `cancelled`; no allow option is ever selected. Unknown agent requests get `-32601`.
- Only probe-owned child handles are terminated. Never `taskkill /IM` or `/T`, never by image name.
- Output is redacted: no absolute paths, session ids, prompt or reply text, titles, tokens, raw provider errors or stderr contents. Errors print as `kind=<category> code=<number>`.
- Temp working folders are removed in `finally`. Cleanup runs on every path, including failures.
- Asynchronous `stdin`/`stdout` stream errors (for example `EPIPE` or `EIO`) reject every pending request with a sanitized transport failure. The same handler is registered on the `readline` interface over stdout, which re-emits stdout errors and would otherwise raise an uncaught exception. Prompts resolve to a record and never reject, so no rejection can go unhandled.

### How the evidence is measured

- **One clock.** Every timestamp of every process comes from one monotonic clock (`performance.now()`), and every printed time is milliseconds since one probe origin. Times from A and B are therefore directly comparable, regardless of when each process started. (The first revision measured each process relative to its own start, which could fake an overlap.)
- **Progress is not completion.** Progress is a `session/update` for that session while its prompt is open: `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update` or `plan`. Housekeeping updates such as `available_commands_update` do not count. A prompt that completes without progress has no first-progress time, and the overlap is **inconclusive**.
- **Overlap rule.** Q2 is Confirmed only if both prompts end with `end_turn`, both were submitted while the other was still open, and each produced its first progress before the other completed. A rejected prompt (for example an account-level concurrency limit) is Failed. Everything else is Inconclusive.
- **Limits of ACP observation.** The probe sees when updates arrive at the client, not how Cursor schedules work server-side. Interleaved streams prove both sessions produced output in the same window. They do not prove equal throughput or the absence of server-side queuing before the first token.

### Decision matrix (Phase 3 recommendation)

| Outcome | Rule |
| --- | --- |
| **GO** | Q1–Q5 all **Confirmed**: two authenticated processes with distinct sessions, overlapping progress, cancel isolation (A reports `cancelled`, B ends `end_turn` and answers a follow-up), both sessions listed with their cwd and restored in fresh processes, and every probe-owned process exits on stdin EOF without forced termination |
| **NO-GO** | Any of Q1–Q5 **Failed**: one of two simultaneous logins fails, a concurrent prompt is rejected, B is cancelled or disconnected by A's cancel, a probe session fails to load in a fresh process, or a probe-owned process survives forced termination |
| **INCONCLUSIVE** | Anything else: missing, ambiguous or unsupported evidence, an interrupted run, a missing CLI, or an **unauthenticated environment** (both logins refused is not evidence against concurrency). Forced termination that succeeded is safe cleanup but not the Q5 property, so it is Inconclusive |

Q6 is a separate manual risk: it never changes the outcome and is always printed with it (`q6=manual-risk-open`). Q7 is an observation without thresholds and never changes the outcome.

### Live Windows run (2026-10-29)

| Check | Result |
| --- | --- |
| OS | Windows 11 Enterprise (win32) |
| Node.js | v22.23.1 |
| `agent --version` | `2026.09.15-d2fe57e` (`%LOCALAPPDATA%\cursor-agent`, wrapper resolution) |
| `agent status` | Logged in (account not recorded). The earlier revision of this section reported "Not logged in"; that came from a different, unauthenticated environment |
| `--check-env` | ok, no spawn |
| `--live --i-approve-cursor-usage` | Run once with the owner's explicit approval. Exit 0, 72 s total, 4 probe-owned processes (max 2 at a time), 7 prompts |

Sanitized evidence (times are ms since the probe origin):

| Step | A | B |
| --- | --- | --- |
| Q2 submitted | 15554 | 15618 |
| Q2 first progress | 22105 | 22265 |
| Q2 last progress | 23165 | 23745 |
| Q2 completed | 23661, `end_turn`, 64 progress events | 24155, `end_turn`, 63 progress events |
| Q3 submitted | 24155 | 24156 |
| Q3 first progress | 30653 | 30807 |
| Q3 completed | 30832, **`cancelled`** (cancel sent right after B's first progress) | 35157, **`end_turn`**, 604 progress events, last progress 34803 |
| Q3 follow-up | — | `end_turn` at 42462 |
| Q4 list (on A) | 1 page, 28 rows, exhausted; A listed with its cwd | B listed with its cwd |
| Q4 restore | C: load ok, 3 replay events, follow-up `end_turn` | D: load ok, 9 replay events, follow-up `end_turn` |
| Q5 close | A, C: no exit within 5 s of stdin EOF; exited after `child.kill()` | B, D: same |
| Transport | 0 malformed lines, 0 unknown responses, 0 foreign updates, 0 permission requests in all four processes | |

Resource observations (Q7, `Get-Process` working set and cumulative CPU seconds; one sample each, not a benchmark):

| Phase | Working set | CPU seconds (cumulative) |
| --- | --- | --- |
| One idle process (A, after initialize) | 167 MB | 2.4 |
| Two idle processes (after `session/new`) | A 188 MB, B 200 MB | A 4.4, B 3.6 |
| "Working" (1 s after submit) | A 193 MB, B 148 MB | A 4.6, B 4.1 |
| Restored idle process (C, after initialize) | 188 MB | 3.9 |

The "working" row of this run was taken 1 s after submission, about 5.5 s **before** either session streamed, so it reflects two processes waiting on the provider, not streaming. The probe now waits until both sessions show progress before taking that sample (labelled `working-unconfirmed` if they never do). CPU seconds are cumulative since process start and include startup.

### Q1–Q7 acceptance table

| Question | Status | Evidence | Limitations |
|---|---|---|---|
| Q1 — Two authenticated processes | **Confirmed** | A and B authenticated simultaneously with `cursor_login`, created distinct sessions, and both stayed usable (A two turns, B three). C and D authenticated afterwards, so neither login logged the other out | One run, one account, one machine |
| Q2 — Overlapping execution | **Confirmed** | Both "count to 30" turns streamed in the same window on one clock: A 22105–23165 ms, B 22265–23745 ms (≈900 ms of overlapping streams); each started streaming before the other completed; both `end_turn`. Not merely two live processes or two pending requests | ACP shows arrival of updates, not server-side scheduling. Both first tokens arrived ≈6.5 s after submit, so possible queuing before the first token cannot be ruled out. One round, short prompts |
| Q3 — Cancellation isolation | **Confirmed** | `session/cancel` for A only: A `cancelled` 25 ms after; B kept streaming for ≈4 s (604 events), ended `end_turn`, then answered a follow-up `end_turn` | Single cancel timing. The cancel went out right after B's first progress, so B's turn was only just under way |
| Q4 — Discovery and restoration | **Confirmed** | `session/list` (1 page, exhausted) returned both probe sessions with matching cwds. After A and B exited, fresh C and D loaded them concurrently in their original folders, replayed history (3 and 9 events) and answered a follow-up | Did not test `session/load` of a session that is still live in another process (Q11). Two probe sessions remain in the account's history (`session/close` is not advertised) |
| Q5 — Process termination | **Inconclusive** (property not met) | 0 of 4 `agent acp` processes exited within 5 s of stdin EOF; all 4 exited after `child.kill()` on their own handle. Matches the 2026-10-14 spike | Whether they exit later than 5 s was not measured. A real DeskPet crash (S10) was not exercised |
| Q6 — Subprocess cleanup | **Inconclusive** | The probe denies every permission, and no permission request arrived, so no agent subprocess was started | Manual procedure only (below) |
| Q7 — Resource usage | **Measured** | ≈167–200 MB working set per idle process; about 2.4–4.6 CPU-seconds each by the end of setup | Single samples; the working sample of this run predates streaming (see above). Observation, not a benchmark |

### Manual Q6 procedure (probe-owned PIDs only)

Use only with PIDs positively recorded from a probe run, never from a broad process list by image name:

1. The stock probe denies every permission, so it never starts a shell. A private one-off that allows a single `ping -n 60 127.0.0.1` must record the grandchild PID **and** creation time (architecture §18.4 step 3) before dispose.
2. Dispose the probe client (stdin close, then kill of the ACP root handle only).
3. Re-check the recorded grandchild by PID and creation time. If it survives, the only acceptable future cleanup is parent-PID **and** creation-time verification (§18.4). Never `taskkill /T` or `/IM`.

### Recommendation for Phase 3 (`ConversationRuntime` extraction)

**INCONCLUSIVE** under the matrix above: Q1–Q4 are Confirmed, and **Q5 blocks GO**.

- Concurrency itself held on this machine: two independent `agent acp` processes authenticated together, streamed at the same time, cancelled independently, and both sessions were discoverable and restorable in fresh processes.
- What must be reconsidered before treating the architecture as fully validated is the process-exit assumption. `agent acp` does **not** exit on stdin EOF within 5 s. A normal quit is still safe, because §6.4's dispose escalates to `child.kill()`, and that worked 4/4. But §6.4, §16 ("Main process killed") and §18.4 rely on stdin EOF as the **only** cleanup after a forced kill of DeskPet. That cleanup is now known not to happen within seconds, so a DeskPet crash with two live sessions should be expected to leave two agent processes running.
- Owner decision needed: either (a) accept this as a documented risk and proceed with Phase 3 (the extraction does not change process ownership), or (b) first add orphan handling to the plan for PR 4/5: a Job Object (§17) or a startup sweep restricted to recorded PID + creation time (§18.4).
- **Owner decision (2026-10-29): (b).** Orphans must not run for an unknown time. The plan now has **PR 2b, Agent lifetime guard** (architecture §6.5, D-023):
  - Every agent runs under a small pure-Node guard that ends it, and its positively identified descendants, when DeskPet ends for any reason.
  - A startup sweep driven by a PID + creation-time ledger ends anything left before any spawn or Continue.
  - PR 2b is independent of the `ConversationRuntime` extraction and also fixes today's single session. It must land before PR 5 enables two sessions.
  - The Q5 observation above is unchanged, and the probe's own verdict stays INCONCLUSIVE; the decision addresses its consequence.
- Q6 stays a manual, open risk either way.
