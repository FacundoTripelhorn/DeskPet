import { memo, useEffect, useMemo, useState } from "react";
import { Icon } from "./icons";
import { copyText } from "./clipboard";
import { stepLabel, stepSymbol } from "./step-status.mjs";
import { parseMarkdown } from "./safe-markdown.mjs";
import { messageNote } from "./history.mjs";
import type { ChatMessage, MessageStep } from "./types";

type InlineToken = { type: string; text: string };
type MarkdownBlock =
  | { type: "code"; language: string; filename: string; text: string }
  | { type: "paragraph" | "heading" | "quote"; level?: number; inline: InlineToken[] }
  | { type: "list"; ordered: boolean; items: InlineToken[][] }
  | { type: "table"; headers: InlineToken[][]; align: Array<"left" | "center" | "right">; rows: InlineToken[][][] };

function Inline({ tokens }: { tokens: InlineToken[] }) {
  return <>{tokens.map((token, index) => {
    switch (token.type) {
      case "code": return <code className="dp-inline-code" key={index}>{token.text}</code>;
      case "strong": return <strong key={index}>{token.text}</strong>;
      case "em": return <em key={index}>{token.text}</em>;
      default: return <span key={index}>{token.text}</span>;
    }
  })}</>;
}

function CodeBlock({ block }: { block: Extract<MarkdownBlock, { type: "code" }> }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 1400);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    setCopied(await copyText(block.text));
  }
  return (
    <section className="dp-code-block" aria-label={block.language ? `${block.language} code` : "Code block"}>
      <div className="dp-code-head">
        <span className="dp-code-meta">{block.language || "Code"}{block.filename ? ` · ${block.filename}` : ""}</span>
        <button type="button" className="small quiet" onClick={() => void copy()} aria-label={copied ? "Code copied" : "Copy code"}>
          <Icon name="copy" /> {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre tabIndex={0}><code>{block.text}</code></pre>
    </section>
  );
}

function MarkdownContent({ text }: { text: string }) {
  const blocks = useMemo(() => parseMarkdown(text) as MarkdownBlock[], [text]);
  return (
    <div className="dp-markdown">
      {blocks.map((block, index) => {
        switch (block.type) {
          case "code": return <CodeBlock key={index} block={block} />;
          case "table":
            return (
              <div key={index} className="dp-table-scroll" tabIndex={0} role="region" aria-label="Scrollable Markdown table">
                <table className="dp-table">
                  <thead><tr>{block.headers.map((head, col) =>
                    <th key={col} scope="col" style={{ textAlign: block.align[col] }}>
                      <Inline tokens={head} />
                    </th>,
                  )}</tr></thead>
                  <tbody>{block.rows.map((row, rowIndex) =>
                    <tr key={rowIndex}>{row.map((cell, col) =>
                      <td key={col} style={{ textAlign: block.align[col] }}>
                        <Inline tokens={cell} />
                      </td>,
                    )}</tr>,
                  )}</tbody>
                </table>
              </div>
            );
          case "heading": {
            const Heading = (`h${Math.min(4, block.level! + 2)}`) as "h3" | "h4";
            return <Heading key={index}><Inline tokens={block.inline} /></Heading>;
          }
          case "quote": return <blockquote key={index}><Inline tokens={block.inline} /></blockquote>;
          case "list": {
            const content = block.items.map((item, i) => <li key={i}><Inline tokens={item} /></li>);
            return block.ordered ? <ol key={index}>{content}</ol> : <ul key={index}>{content}</ul>;
          }
          default: return <p key={index}><Inline tokens={block.inline} /></p>;
        }
      })}
    </div>
  );
}

function StepTrail({ steps, working }: { steps: MessageStep[]; working: boolean }) {
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { if (working) setExpanded(true); else setExpanded(false); }, [working]);
  if (!steps.length) return null;
  const denied = steps.filter((step) => step.status === "denied").length;
  const done = steps.filter((step) => step.status === "completed").length;
  const cancelled = steps.filter((step) => step.status === "cancelled").length;
  const title = `${steps.length} step${steps.length === 1 ? "" : "s"} · ${done} done${denied ? ` · ${denied} denied` : ""}${cancelled ? ` · ${cancelled} cancelled` : ""}`;
  return (
    <details className="dp-step-trail" open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>{title}</summary>
      <ul>
        {steps.map((step) => (
          <li key={step.id} className={`dp-step dp-step-${step.status}`}>
            <span className="dp-step-symbol" aria-hidden="true">{stepSymbol(step.status)}</span>
            <span>{step.title}</span>
            <span className="dp-step-state">{stepLabel(step.status)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Message({ message, onCopy, copied, onRemoveQueued, removingQueued, waiting = false }: {
  message: ChatMessage;
  onCopy(message: ChatMessage): void;
  copied: boolean;
  onRemoveQueued(id: string): void;
  removingQueued: boolean;
  /** A command card under this reply waits for the person (Issue #19): it is not "Thinking…". */
  waiting?: boolean;
}) {
  const isAssistant = message.role === "assistant";
  const note = messageNote(message);
  const working = message.status === "streaming";
  return (
    <article className={`bubble bubble-${message.role} bubble-${message.status}`} data-message-id={message.id}>
      {isAssistant ? (
        <>
          {message.content ? <MarkdownContent text={message.content} /> : working && !waiting ? <p className="dp-thinking">Thinking…</p> : null}
          <StepTrail steps={message.steps ?? []} working={working} />
          {working && !waiting && <span className="dp-stream-caret" aria-hidden="true" />}
        </>
      ) : message.content ? <p>{message.content}</p> : null}
      {message.role === "user" && message.status === "queued" ? (
        <div className="queued-message-actions">
          <span className="bubble-note">Sends after this reply</span>
          <button type="button" className="small quiet" disabled={removingQueued}
            onClick={() => onRemoveQueued(message.id)} aria-label="Remove queued message">
            {removingQueued ? "Removing…" : "Remove"}
          </button>
        </div>
      ) : note ? <span className="bubble-note">{note}</span> : null}
      {isAssistant && message.content && (
        <button type="button" className="copy" onClick={() => onCopy(message)}>
          <Icon name="copy" /> {copied ? "Copied" : "Copy"}
        </button>
      )}
    </article>
  );
}

function equalSteps(a?: MessageStep[], b?: MessageStep[]) {
  if (a === b) return true;
  if ((a?.length ?? 0) !== (b?.length ?? 0)) return false;
  return (a ?? []).every((step, i) => {
    const other = b?.[i];
    return other?.id === step.id && other.title === step.title && other.kind === step.kind && other.status === step.status;
  });
}

/** Snapshot publishes frequently: completed messages should not rerender on every delta. */
export const RichMessage = memo(Message, (a, b) =>
  a.message.id === b.message.id && a.message.role === b.message.role
  && a.message.content === b.message.content && a.message.status === b.message.status
  && a.copied === b.copied && a.removingQueued === b.removingQueued && a.waiting === b.waiting
  && equalSteps(a.message.steps, b.message.steps),
);
