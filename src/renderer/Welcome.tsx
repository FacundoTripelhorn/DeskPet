import { WELCOME } from "./first-run-help.mjs";

/** Optional help inside an empty chat. One dismiss button; the composer never waits on it. */
export function Welcome({ onDismiss }: { onDismiss(): void }) {
  return (
    <aside className="welcome" aria-label={WELCOME.title}>
      {WELCOME.lines.map((line) => <p key={line}>{line}</p>)}
      <button type="button" className="small" onClick={onDismiss}>{WELCOME.dismiss}</button>
    </aside>
  );
}
