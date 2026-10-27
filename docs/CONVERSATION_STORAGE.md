# Conversation storage

DeskPet keeps a local copy of each conversation so it survives a restart and can be read again from **History**. This copy belongs to DeskPet. It is not Cursor's session store. Showing a saved conversation does not by itself restore Cursor's context; **Continue in Cursor** may call `session/load` when the agent advertises it. Provider `session/list` is separate discovery and is not merged into this library.

## Where

`<userData>/conversations/`, where `<userData>` is Electron's `app.getPath("userData")` (`%APPDATA%\deskpet` on Windows). It is separate from `general-chat/` (the ACP working folder) and from `pet-position.json`.

```
conversations/
  index.json                 list of conversations and the last selection
  <uuid>.json                one file per conversation
  <uuid>.json.corrupt        a damaged file, moved aside (never deleted)
  index.json.corrupt         a damaged index, moved aside
```

Only the Electron main process reads or writes this folder. The renderer names a conversation by its UUID through IPC and never sees a path.

## Format, version 1

`<uuid>.json`:

```json
{
  "version": 1,
  "id": "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
  "title": "Plan the week",
  "titleSource": "auto",
  "provider": "cursor",
  "providerSessionId": "the id from session/new, or null",
  "context": { "kind": "general", "cwd": "C:\\Users\\me\\AppData\\Roaming\\deskpet\\general-chat", "label": "General chat" },
  "createdAt": 1792170000000,
  "updatedAt": 1792170042000,
  "status": "ended",
  "messages": [
    { "id": "…", "role": "user", "createdAt": 1792170000000, "content": "Plan the week", "status": "complete" },
    { "id": "…", "role": "assistant", "createdAt": 1792170001000, "content": "Sure…", "status": "complete" }
  ]
}
```

- `id` is a random UUID created by DeskPet. It is also the file name, so nothing else is accepted.
- `providerSessionId` is the Cursor session id this conversation used. It is kept for a later `session/load` (phase 3) and is never reused by a new conversation.
- `context.kind` is `general` or `project`. `context.cwd` is the original absolute working folder. `context.label` is "General chat" or the folder name.
- `titleSource` is `auto` (from the first user message) or `user` (renamed).
- Times are milliseconds since the epoch.
- `status`: `active` (DeskPet had a live Cursor session for it when it was written), `ended`, or `interrupted` (the session went away while a turn was running, queued, or starting).
- Message `status`: user `complete`, `queued`, `unsent`; assistant `streaming`, `complete`, `cancelled`, `error`, `interrupted`. `pending` messages (waiting for the first session) are not written.
- `unreadMessageIds` (optional, Issue #26): ids of finished assistant replies not seen yet, in transcript order. Written only when something is unread, so a conversation with nothing unread is byte-for-byte the version 1 format. On read, an id is kept only if it names a `complete` assistant message with text or steps in this file; duplicates and anything else are dropped, and at most the newest 100 are kept. A file without the field, including every file from an older DeskPet, has nothing unread. The newest copy of a conversation decides: a later save carries the current list, so a read reply never comes back. An older DeskPet ignores and drops the field when it rewrites the file, which at worst clears the marker.

`index.json`:

```json
{ "version": 1, "selectedId": "uuid or null", "conversations": [ { "id": "…", "title": "…", "titleSource": "auto", "provider": "cursor", "context": { "kind": "general", "label": "General chat" }, "createdAt": 0, "updatedAt": 0, "status": "ended", "messageCount": 2 } ] }
```

Index entries may also carry `unreadCount` (Issue #26), a positive integer, so the unread marker and History know about saved conversations without opening every file. It is absent when nothing is unread, and it is recomputed from the files whenever the index is rebuilt. The count written into the index always describes the conversation file as it is on disk, never a newer copy still waiting to be written, so the index cannot claim a reply was read while the file still has it unread. Because it is a cache, startup opens the file of every conversation whose entry has a count and takes the count from the file, and **Mark as read** on a conversation whose file has nothing unread repairs the entry. Startup also counts the unread replies of any conversation file written at or after the index (DeskPet stopped between the two writes), without moving, dropping or keeping anything; a damaged file stays listed and is handled when opened, as before. So an index write that failed before quitting can never leave a marker the file does not support, nor hide one it does.

The index is a cache of the conversation files and has no paths. The files are the source of truth.

Only these fields are written. Tool calls, tool input, permission requests, activity, auth state, and raw ACP messages are never stored.

## Limits

Retention is explicit and non-destructive by default.

- Conversations are not deleted automatically. There is no conversation-count cap. Startup and save never remove files to make room. The only delete is **Remove** in History, after confirmation, and it deletes only that conversation's file. Cursor sessions and project folders are never touched.
- The persisted transcript is complete and in order. New messages append. A later save updates messages that share an id (for example a streaming reply becoming complete) and never overwrites the file with a shorter live window. Records this format already wrote stay readable.
- The live panel keeps the latest 80 messages in memory so snapshots and token updates stay small. History and the file keep the full transcript. Streaming still batches writes (about once a second). The full file is serialized on those batched writes and on immediate flushes, not on every token.
- 100,000 characters per message (the tail of an assistant reply, the start of a user message).
- 80-character titles. Automatic titles are cut at a word boundary near 60 characters.
- A conversation write over 32 MB is refused. The previous file stays, and the panel shows the save-failure notice. An existing conversation file over 32 MB is left on disk and left out of History; it is not deleted. The index may be up to 32 MB so a large History list stays readable. A damaged index is rebuilt from the conversation files and does not delete them.

## Writes

- Every write goes to `<file>.<random>.tmp` and is renamed into place. A briefly locked file (`EPERM`, `EACCES`, `EBUSY`, common with Windows indexers and antivirus) is retried three times. `flush: true` asks Node to sync the temp file before the rename.
- Writes are serialized through one queue, so two writes never overlap.
- A streaming reply is batched: at most one write per second while text arrives. A sent message, a completed, cancelled, or failed reply, a discarded queued message, a disconnect, a rename, a reply being read, and New conversation write right away. Reading a reply does not change `updatedAt`, so it never reorders History.
- Marking replies read is reported only once the conversation file has it. For a saved conversation the write goes through the same queue as everything else and starts from its newest copy (a waiting save, else the file). For the active conversation, every copy saved from that moment leaves the reply out, and the reply leaves the marker only after the store confirms the file was written. If the write fails, the reply stays unread, **Mark as read** reports the failure, and the usual save notice shows. A conversation that ends (New conversation, quit) while a read is still being confirmed is saved with that reply unread; if the confirmation then succeeds, the read is applied to the ended conversation, and if it fails there is nothing to undo. Quitting writes the active conversation, stops Cursor, and waits up to 3 seconds for the write.
- A failed write keeps the conversation in memory and keeps the newest copy for the next attempt. The panel shows a short notice. The Cursor session is not touched.

## Reading and recovery

- A missing folder is an empty History.
- A damaged or unrecognized index is moved aside and rebuilt by scanning the conversation files.
- A conversation file that is not valid JSON, is too large, or has the wrong shape is moved aside as `.corrupt` and left out. The rest still load.
- A file with a **newer** `version` is left untouched and out of History, so downgrading DeskPet never overwrites it.
- Leftover `.tmp` files are removed at startup.
- A conversation still marked `active` was open when DeskPet stopped (a crash or forced shutdown). It is revived and written back:
  - a `streaming` reply becomes `interrupted` and keeps its partial text;
  - `queued` and `pending` user messages become `unsent`;
  - the conversation becomes `interrupted` if a turn was in flight, otherwise `ended`.
  Nothing is marked complete and nothing is sent again.

## Privacy

Transcripts on disk can contain sensitive text: anything you typed and anything Cursor replied. Before writing, DeskPet applies the transcript redaction (bearer tokens, `api_key=`-style pairs, emails) plus a few known token shapes (PEM private keys, `sk-…`, GitHub `ghp_…`/`github_pat_…`, AWS access key ids, Slack `xox…`, Google `AIza…`, JWT-like strings). Pattern matching cannot catch every secret. User messages are shown unredacted while the conversation is live and redacted once they are read back from disk.

Removing a conversation in History deletes only its file in this folder. It does not delete the Cursor session, the working folder, or other conversations. Deleting the folder clears all local history. DeskPet does not log prompts or transcripts and has no telemetry.

## Migration plan

1. Every file carries `version`. Readers accept only versions they know.
2. A format change bumps `CONVERSATION_VERSION` (and `INDEX_VERSION` if the index changes) in `src/app/conversation-record.mjs`.
3. `migrateConversation` gets one step per version (`v1 → v2`, then `v2 → v3`), applied in order on read. The result is written back in the new version on the next save of that conversation; untouched files stay in the old version and are migrated whenever they are read.
4. The index is a cache: an unknown index version is moved aside and rebuilt from the files, so it needs no migration step of its own.
5. Files with a version newer than the running DeskPet are never rewritten.
6. Phase 3 is expected to add fields (for example, whether `session/load` was verified for a conversation) without removing any. New optional fields can be added within version 1 when older readers can ignore them; anything that changes meaning bumps the version.
