import type { Snapshot } from "./types";
import { loginLabel } from "./panel-settings.mjs";

interface Props {
  snapshot: Snapshot;
  checking: boolean;
  onCheck(): void;
  onClose(): void;
  onDesktopPreviews(enabled: boolean): void;
}

/** Secondary screen: diagnostics, desktop preferences and safety information.
 * Deliberately no fake theme selector or ACP permission controls. */
export function PanelSettings({ snapshot, checking, onCheck, onClose, onDesktopPreviews }: Props) {
  const active = snapshot.sessions.some((session) => session.active);
  const ended = snapshot.sessions.length > 0 && !active;
  const hasActivity = snapshot.tools.length > 0 || snapshot.permissions.length > 0;

  return (
    <section id="panel-settings" className="panel-settings" aria-label="Settings and diagnostics">
      <div className="panel-settings-head">
        <h2>Settings & diagnostics</h2>
        <button type="button" className="small" onClick={onClose}>Back to chat</button>
      </div>

      <section className="settings-group" aria-label="Desktop notifications">
        <h3>Desktop</h3>
        <label className="preview-toggle">
          <input
            type="checkbox"
            checked={snapshot.desktopPreviews}
            onChange={(event) => onDesktopPreviews(event.target.checked)}
          />
          Show temporary desktop previews
        </label>
        <p className="muted">Controls the temporary reply bubble, not whether replies are saved. A persistent unread marker is planned separately.</p>
      </section>

      <section className="settings-group" aria-label="Cursor diagnostics">
        <h3>Cursor connection</h3>
        <dl className="facts">
          <div><dt>Cursor CLI</dt><dd>{snapshot.cli.detail}</dd></div>
          <div><dt>Login</dt><dd>{loginLabel(snapshot)}</dd></div>
          <div>
            <dt>Folder</dt>
            <dd title={snapshot.projectDirectory ?? ""}>
              {snapshot.projectDirectory ?? "General chat uses a DeskPet folder in its app data. It is not a confinement boundary."}
            </dd>
          </div>
          <div>
            <dt>Session</dt>
            <dd>{active ? "Open" : ended ? "Ended" : snapshot.setup ? "Starting" : "Starts with your first message. One Cursor session at a time."}</dd>
          </div>
        </dl>
        <button type="button" className="small" onClick={onCheck} disabled={checking || Boolean(snapshot.setup)}>
          {checking ? "Checking…" : "Check Cursor"}
        </button>
      </section>

      {hasActivity && (
        <section className="settings-group" aria-label="Tool activity">
          <h3>Activity & permissions</h3>
          {snapshot.permissions.length > 0 && (
            <ul className="notices">
              {snapshot.permissions.map((notice, index) => (
                <li key={`${notice.title}-${index}`}>
                  <strong>{notice.decision === "allow-once" ? "Allowed once" : notice.decision === "reject" ? "Permission rejected" : "Permission not approved"}</strong>
                  <span>{notice.kind ? `${notice.kind}: ` : ""}{notice.title}</span>
                  <p>{notice.explanation}</p>
                </li>
              ))}
            </ul>
          )}
          {snapshot.tools.length > 0 && (
            <ul className="tools">
              {snapshot.tools.map((tool) => (
                <li key={tool.id}><span>{tool.status || "tool"}</span>{tool.title}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      <section className="settings-group settings-safety" aria-label="Permissions and safety">
        <h3>Permissions & security</h3>
        <p>When Cursor asks to run a command it described exactly, the request waits in the panel for Allow once or Deny, and is denied after 10 minutes without an answer. Other permissions are rejected automatically. Nothing is approved automatically, and there is no "always allow".</p>
        <p>Some reads can still run without asking, including outside the selected folder, and so can anything Cursor's own settings allow. Choosing a project is context, not a sandbox.</p>
      </section>
    </section>
  );
}
