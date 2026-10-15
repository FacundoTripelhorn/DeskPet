# DeskPet — Technical Decisions

These decisions capture current intent; anything marked *proposed* must be validated before being treated as a fact.

## D-001 — Local-first personal project

**Accepted.** Focus on a usable, reliable one-developer project. No hosted account, server, subscription billing, enterprise features or unnecessary infrastructure for MVP.

## D-002 — Cursor is provider #1

**Accepted.** The 2026-10-14 spike confirmed `agent acp` on this machine: sessions, streaming, shell permission requests, cancellation, and `session/load`. Mid-turn steering was not verified. `session/resume` is not advertised.

Use Cursor Agent CLI via the official ACP endpoint (`agent acp`) to investigate a direct DeskPet ↔ Cursor connection.

Using Cursor Agent to **develop** DeskPet is not the same thing as integrating it **as a provider**.

## D-003 — Validate before selecting the UI shell

**Accepted.** Build `spikes/cursor-acp/` first. Do not generate Electron, React, Tauri, database or sprite scaffolding as part of the spike.

## D-004 — Provider-independent session events

**Accepted as design boundary.** Translate raw provider messages to normalized events/states before they reach the future UI. Capability discovery must represent unsupported operations honestly.

## D-005 — Provider-owned authentication

**Accepted.** Use provider-approved login flows, never copy tokens into DeskPet or the repo. The first Cursor test should not require an extra API key.

## D-006 — Explicit, conservative permissions

**Accepted.** No blanket auto-approvals. Unknown shell and write requests are denied. The 2026-10-14 spike client could allow one inspected `git status --short`. That automatic allowance is historical. D-011 is the current rule.

## D-007 — Keep room for multiple providers and runtimes

**Accepted as boundary, not implementation scope.** Codex app-server is a second-provider candidate; Claude Code and Grok Build may follow. Remote agents/Grok Bot are future runtime options.

Do not build a universal abstraction before observing the first real adapter. That adapter is `src/providers/cursor/`.

## D-008 — Future application stack

**Proposed, deferred.** Electron + TypeScript + React + local SQLite. Re-evaluate only after ACP validation; do not install these for the spike.

## D-009 — Session safety

**Accepted for MVP.** Avoid multiple simultaneous write-capable sessions in the same working directory. Future Git worktrees may enable isolation.

## D-010 — Pet identity

**Accepted as direction.** A small original pixel-art companion is the product's primary surface. Character details are in `docs/DINOSAURIO.md`; animation is driven by real events, without additional model calls.

## D-011 — Cursor adapter bounds

**Accepted.** `CursorAdapter` is the only provider implementation. It emits normalized events and does not expose raw ACP to a future UI. `steering` stays false until a mid-turn send is tested, so `TurnQueue` holds the next instruction. A cancellation or a failed turn does not start instructions that were waiting. Resume calls `session/load` only when the agent advertises it. A tool update that never sent `session/request_permission` is not an approval. Automatic shell approval is off: DeskPet cannot prove which executable the agent will resolve, so a title, a bare `git` name, or a path is not authorization. `allow-always` is never selected. `--allow-git-status-once` is not accepted. Interactive manual approval is a pending MVP capability. `CursorAdapter` does not implement it, and `manualAllowOnce` is not a working interactive approval flow. `createSession` and `resumeSession` reserve the single write-capable slot synchronously before their first await. An unexpected `agent acp` exit rejects outstanding requests, reports `provider_disconnected`, and does not launch a replacement until the caller creates or resumes a session. One adapter instance keeps a single write-capable session. No application shell in this step.
