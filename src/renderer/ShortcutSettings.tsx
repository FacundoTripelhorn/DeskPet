import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ShortcutChange, ShortcutSource, isModifierCode } from "../desktop/accelerator.mjs";
import { CANCEL_CODE, SHORTCUT_NAMES, shortcutProblemText, shortcutStatusText } from "./shortcut-settings.mjs";
import type { ShortcutRequest, ShortcutsState } from "./types";

type ShortcutItem = ShortcutsState["items"][number];

interface Props {
  shortcuts: ShortcutsState;
  onChange(request: ShortcutRequest): void;
  onRecording(recording: boolean): void;
}

interface RowProps {
  item: ShortcutItem;
  recording: boolean;
  onStart(): void;
  onCancel(): void;
  onChange(request: ShortcutRequest): void;
}

/** Captures the next chord. It never runs as an app action: main holds the shortcuts off. */
function Recorder({ item, onCancel, onChange }: Omit<RowProps, "recording" | "onStart">) {
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    const { code, ctrlKey, altKey, shiftKey, metaKey } = event.nativeEvent;
    if (isModifierCode(code)) return;
    if (code === CANCEL_CODE && !ctrlKey && !altKey && !shiftKey && !metaKey) {
      onCancel();
      return;
    }
    onChange({ action: item.action, change: ShortcutChange.SET, press: { code, ctrlKey, altKey, shiftKey, metaKey } });
  }
  return (
    <button
      type="button"
      className="shortcut-recorder"
      autoFocus
      aria-label={`Press the new shortcut for ${SHORTCUT_NAMES[item.action]}, or Escape to cancel`}
      onKeyDown={onKeyDown}
      onBlur={onCancel}
    >
      Press a shortcut… (Esc cancels)
    </button>
  );
}

function ShortcutRow({ item, recording, onStart, onCancel, onChange }: RowProps) {
  const name = SHORTCUT_NAMES[item.action];
  return (
    <li className="shortcut-row">
      <div className="shortcut-head">
        <span className="shortcut-name">{name}</span>
        {recording
          ? <Recorder item={item} onCancel={onCancel} onChange={onChange} />
          : <kbd className="shortcut-chord">{item.accelerator ? item.label : "Off"}</kbd>}
      </div>
      <p className="muted shortcut-status">{shortcutStatusText(item)}</p>
      {item.editable && !recording && (
        <div className="shortcut-actions">
          <button type="button" className="small" onClick={onStart} aria-label={`Change ${name}`}>Change</button>
          {item.accelerator && (
            <button type="button" className="small" aria-label={`Turn off ${name}`} onClick={() => onChange({ action: item.action, change: ShortcutChange.DISABLE })}>Turn off</button>
          )}
          {item.source !== ShortcutSource.DEFAULT && (
            <button type="button" className="small" aria-label={`Reset ${name} to default`} onClick={() => onChange({ action: item.action, change: ShortcutChange.RESET })}>Reset</button>
          )}
        </div>
      )}
    </li>
  );
}

/** Settings' Keyboard shortcuts: each global shortcut as it really is, and its controls. */
export function ShortcutSettings({ shortcuts, onChange, onRecording }: Props) {
  const [recording, setRecording] = useState<ShortcutItem["action"] | null>(null);
  const active = useRef(false);
  // Set once main reports the shortcuts held off for this recorder.
  const held = useRef(false);
  const stop = (sendStop: boolean) => {
    if (!active.current) return;
    active.current = false;
    held.current = false;
    setRecording(null);
    if (sendStop) onRecording(false);
  };
  useEffect(() => {
    if (!active.current) return;
    if (shortcuts.recording) {
      held.current = true;
      return;
    }
    // The shortcuts came back on (the time limit ran out): a chord pressed now would run,
    // so the recorder must not stay open.
    if (held.current) stop(false);
  }, [shortcuts.recording]);
  // Settings can be replaced with no blur (main opens History or a conversation): end the
  // recording then too, so the shortcuts do not stay off until the time limit.
  const latestOnRecording = useRef(onRecording);
  latestOnRecording.current = onRecording;
  useEffect(() => () => {
    if (active.current) latestOnRecording.current(false);
  }, []);
  const notice = shortcuts.notice;
  if (shortcuts.items.length === 0) return null;
  return (
    <section className="settings-group" aria-label="Keyboard shortcuts">
      <h3>Keyboard shortcuts</h3>
      {notice && <p className="settings-notice" role="alert">{SHORTCUT_NAMES[notice.action as ShortcutItem["action"]]}: {shortcutProblemText(notice.problem)}</p>}
      <ul className="shortcut-list">
        {shortcuts.items.map((item) => (
          <ShortcutRow
            key={item.action}
            item={item}
            recording={recording === item.action}
            onStart={() => {
              active.current = true;
              setRecording(item.action);
              onRecording(true);
            }}
            onCancel={() => stop(true)}
            onChange={(request) => {
              // A recorded change ends recording in main, which registers the shortcuts again.
              stop(false);
              onChange(request);
            }}
          />
        ))}
      </ul>
      <p className="muted">Shortcuts work in every app. If one stops working, the tray icon still shows Dinosaurio and opens Settings.</p>
    </section>
  );
}
