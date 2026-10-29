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

Architecture reference: [CONCURRENT_SESSIONS_ARCHITECTURE.md](CONCURRENT_SESSIONS_ARCHITECTURE.md) (PR #50). This section answers open questions Q1–Q7 with a standalone diagnostic. It does **not** implement `SessionManager`, `ConversationRuntime`, concurrent UI, or any production behavior change.

### Probe script

| Item | Value |
| --- | --- |
| Script | `scripts/probe-concurrent-sessions.mjs` |
| Client helper | `scripts/probe-concurrent-client.mjs` |
| Sanitizer | `scripts/probe-concurrent-sanitize.mjs` (reuses `probe-session-list-sanitize.mjs`) |
| Deterministic tests | `scripts/probe-concurrent-sessions.test.mjs` (fake ACP; no Cursor auth / no live usage) |
| CLI under test | `agent` 2026.09.15-d2fe57e |

```powershell
# Harmless: launch resolution + instructions only. No ACP spawn. No prompts. No usage.
node .\scripts\probe-concurrent-sessions.mjs --check-env

# Live: two independent agent acp processes, temp cwds, short read-only prompts.
# Requires explicit approval. May consume Cursor usage. Deny-by-default for tool permissions.
node .\scripts\probe-concurrent-sessions.mjs --live --i-approve-cursor-usage
```

Safety guarantees of the probe:

- Client filesystem write and terminal capabilities are off.
- `session/request_permission` is always answered with `cancelled` (never allow shell or writes).
- Only probe-owned children are disposed (stdin close → grace → `child.kill()` on that handle). Never `taskkill /IM` or `/T`.
- Shareable stdout is redacted: no absolute paths, session ids, prompt text, titles, tokens, or raw stderr.
- Temp working directories are created under the OS temp folder and removed in `finally`.

### Live Windows execution status (this environment)

| Check | Result |
| --- | --- |
| OS | Windows (win32) |
| `agent --version` | `2026.09.15-d2fe57e` (`%LOCALAPPDATA%\cursor-agent`) |
| `agent status` | **Not logged in** |
| `--check-env` | Runnable without usage. Probe launch falls back past a PATH-first cloud-worker CLI layout that lacks a sibling `versions/` directory, then selects the real Windows install. Production `resolveAgentLaunch` is unchanged. |
| `--live --i-approve-cursor-usage` | **Not executed** — authentication missing; live prompts also require explicit operator approval |

Automated fake-ACP tests cover dual processes, id routing, overlapping pending prompts, cancel isolation, auth failure, crash, timeout/cleanup, malformed JSON, redaction, partial init failure, unsupported capabilities, and no interaction with unrelated process handles. Those tests are **not** evidence of real Cursor concurrency.

### Q1–Q7 acceptance table

| Question | Status | Evidence | Limitations |
|---|---|---|---|
| Q1 — Two authenticated processes | Inconclusive | CLI present; `--check-env` ok; live dual `authenticate` + `session/new` not run (`agent status` → Not logged in) | Requires `agent login` and `--live --i-approve-cursor-usage` |
| Q2 — Overlapping execution | Inconclusive | Fake-ACP tests confirm the probe can detect `overlapping-progress` vs sequential submit; no live dual `session/prompt` timestamps | Must not claim genuine parallelism from mocks |
| Q3 — Cancellation isolation | Inconclusive | Fake tests cancel only process A; live cancel-while-pending not run | If A finishes before cancel, live result may stay inconclusive |
| Q4 — Discovery and restoration | Inconclusive | Capability-gated `session/list` / `session/load` paths implemented; not exercised live | Populated list rows and cross-process load need an authenticated account |
| Q5 — Process termination | Inconclusive | Probe measures stdin-EOF grace then force-kill of probe-owned handles; live exit timing not measured here | Historical spike (2026-10-14) already observed ACP surviving stdin EOF and needing explicit kill |
| Q6 — Subprocess cleanup | Inconclusive | Probe does **not** auto-run long-lived shells. Manual procedure only (below) | Do not use image-name kills |
| Q7 — Resource usage | Not measured | Windows sampler via `Get-Process` is wired for idle/working phases when live | Observations only; not benchmarks; unavailable when not logged in |

### Manual Q6 procedure (probe-owned PIDs only)

Use only after a live probe prints that two processes started, and only with PIDs you positively recorded from that probe run (never from a broad process list by image name):

1. Note probe labels A/B and their PIDs from Task Manager / `Get-Process -Id` while the probe is paused in a debugger, or extend a private local fork to print `pid=present` counts only.
2. Do **not** allow shell tools in the stock probe (permissions are denied). A private one-off that allows a single `ping -n 60 127.0.0.1` must record the grandchild PID and creation time before dispose.
3. Dispose the probe client (stdin close + kill of the ACP root handle only).
4. Re-check the recorded grandchild PID. If it survives, the only acceptable future cleanup is parent-PID **and** creation-time verification (architecture §18.4) — never `taskkill /T` or `/IM`.

### Recommendation for Phase 3 (`ConversationRuntime` extraction)

**INCONCLUSIVE** in this environment.

- Fake-ACP coverage and the opt-in probe are ready to produce shareable Q1–Q7 evidence.
- Real Cursor concurrency (Q1–Q2) is **unverified** until an authenticated Windows operator runs `--live --i-approve-cursor-usage`.
- Do **not** start the `ConversationRuntime` / `SessionManager` extraction on the strength of mocked tests alone.
- Proceed to Phase 3 only after live evidence shows at least Q1 Confirmed and Q2 Confirmed (or documents a serializing provider limit that forces an architecture revision). If live Q1/Q2 Fail, stop and revise the PR #50 design before extraction.
