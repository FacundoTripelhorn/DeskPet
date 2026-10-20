import { useState } from "react";
import { copyText } from "./clipboard";
import { LOGIN_COMMAND } from "./connection.mjs";

export interface ConnectionNoticeData {
  kind: "cli-missing" | "login-required" | "connection-failed";
  title: string;
  body: string;
  detail: string | null;
  actions: Array<"install-guide" | "copy-login" | "check">;
  reassurance: string | null;
}

interface Props {
  notice: ConnectionNoticeData;
  checking: boolean;
  onCheck(): void;
  onInstallGuide(): void;
}

/** A compact, contextual notice. It sits above the chat and never touches the composer. */
export function ConnectionNotice({ notice, checking, onCheck, onInstallGuide }: Props) {
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null);

  async function onCopy() {
    setCopied((await copyText(LOGIN_COMMAND)) ? "copied" : "failed");
  }

  return (
    <section className={`conn-notice conn-notice-${notice.kind}`} aria-label="Cursor connection">
      <p className="conn-notice-title">{notice.title}</p>
      <p className="conn-notice-body">{notice.body}</p>
      {notice.detail && <p className="conn-notice-detail">{notice.detail}</p>}
      <div className="conn-notice-actions">
        {notice.actions.includes("install-guide") && (
          <button type="button" className="small" onClick={onInstallGuide}>Open Cursor's install guide</button>
        )}
        {notice.actions.includes("copy-login") && (
          <button type="button" className="small" onClick={() => void onCopy()}>
            {copied === "copied" ? "Copied" : copied === "failed" ? "Couldn't copy" : `Copy ${LOGIN_COMMAND}`}
          </button>
        )}
        {notice.actions.includes("check") && (
          <button type="button" className="small" onClick={onCheck} disabled={checking}>
            {checking ? "Checking…" : "Check again"}
          </button>
        )}
      </div>
      <p className="conn-notice-keep">A message that can't start stays in the box.</p>
      {notice.reassurance && <p className="conn-notice-keep">{notice.reassurance}</p>}
    </section>
  );
}
