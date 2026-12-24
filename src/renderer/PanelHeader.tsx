import { DinosaurioPortrait } from "./DinosaurioPortrait";
import { faceForTone } from "./portrait-faces.mjs";
import { Icon } from "./icons";
import { SessionMenu } from "./SessionMenu";

interface PanelHeaderProps {
  statusLabel: string;
  statusTone: string;
  /** "General" or the project folder name, never a path. */
  context: string;
  historyOpen: boolean;
  settingsOpen: boolean;
  /** The conversation the header's End session… acts on (`headerEndSession`), or null for no menu. */
  endTarget: string | null;
  onEndSession(conversationId: string): void;
  onToggleHistory(): void;
  onToggleSettings(): void;
  /** Whether the panel is docked to a screen edge (docs/interface.md 6.12). */
  docked: boolean;
  onToggleDock(): void;
  onClose(): void;
}

/** Dock or undock the panel; pressed while docked (docs/interface.md 6.12). */
function DockButton({ docked, onToggle }: { docked: boolean; onToggle(): void }) {
  return (
    <button
      type="button"
      className="header-action"
      aria-label="Dock to screen edge"
      aria-pressed={docked}
      title={docked ? "Undock: float beside Dinosaurio again" : "Dock to screen edge"}
      onClick={onToggle}
    >
      <Icon name="pin" />
    </button>
  );
}

/**
 * Portrait, name and status line, then the icon actions (docs/interface.md 6.1). The overflow
 * menu with End session… shows only while the shown conversation has a session to end. Stop is
 * never here: it stays in the composer, a separate control and a separate action.
 */
export function PanelHeader(props: PanelHeaderProps) {
  const { statusLabel, statusTone, context, historyOpen, settingsOpen, endTarget, docked } = props;
  return (
    <header className="panel-header">
      <DinosaurioPortrait face={faceForTone(statusTone)} />
      <div className="panel-title">
        <h1>Dinosaurio</h1>
        <p className={`panel-header-status header-status-${statusTone}`} role="status" title={`${statusLabel} · ${context}`}>
          <span className="header-status-dot" aria-hidden="true" />
          <span className="header-status-text">{statusLabel} · {context}</span>
        </p>
      </div>
      {endTarget && <SessionMenu conversationId={endTarget} onEndSession={props.onEndSession} />}
      <DockButton docked={docked} onToggle={props.onToggleDock} />
      <button
        type="button"
        className="header-action"
        aria-label="History"
        title="History: Ctrl+K here, Ctrl+Alt+Shift+H from anywhere"
        aria-expanded={historyOpen}
        aria-controls="history"
        onClick={props.onToggleHistory}
      >
        <Icon name="history" />
      </button>
      <button
        type="button"
        className="header-action"
        aria-label="Settings and diagnostics"
        aria-expanded={settingsOpen}
        aria-controls="panel-settings"
        title="Settings, Cursor diagnostics, and permission information"
        onClick={props.onToggleSettings}
      >
        <Icon name="settings" />
      </button>
      <button type="button" className="header-action" aria-label="Close panel" onClick={props.onClose} title="Close panel (Esc). Dinosaurio stays.">
        <Icon name="close" />
      </button>
    </header>
  );
}
