import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "./icons";
import { MenuKey, movesInMenu, nextMenuIndex, opensMenu } from "./menu-keys.mjs";

const MENU_ID = "session-menu";
const NOTE_ID = "session-menu-end-note";
const ITEM_SELECTOR = '[role="menuitem"]';
/** A press anywhere outside the open menu and its button closes the menu. */
const OUTSIDE_POINTER_EVENT = "pointerdown" satisfies keyof DocumentEventMap;

interface SessionMenuProps {
  /** The shown conversation, from `headerEndSession`. */
  conversationId: string;
  /** Opens the same End session confirmation as History's Active now rows (`docs/design.md`, "Focus and the snapshot"). */
  onEndSession(conversationId: string): void;
}

/**
 * The header's overflow menu for the conversation on screen. A menu button: Enter, Space or the
 * arrow keys open it on its first item, Esc closes it and returns focus to the button, and Tab or a
 * click elsewhere closes it. Its only item asks before anything ends; nothing here sends a request.
 */
export function SessionMenu({ conversationId, onEndSession }: SessionMenuProps) {
  const menu = useMenuButton(conversationId);
  return (
    <div className="session-menu-wrap">
      <button
        ref={menu.triggerRef}
        type="button"
        className="header-action"
        aria-label="Conversation actions"
        title="Conversation actions"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        aria-controls={MENU_ID}
        onClick={menu.toggle}
        onKeyDown={menu.onTriggerKey}
      >
        <Icon name="more" />
      </button>
      {menu.open && (
        <div className="context-menu session-menu" ref={menu.menuRef} id={MENU_ID} role="menu" aria-label="Conversation actions" onKeyDown={menu.onMenuKey}>
          <button
            type="button"
            className="context-option"
            role="menuitem"
            tabIndex={-1}
            aria-label="End session…"
            aria-describedby={NOTE_ID}
            onClick={() => {
              menu.close();
              onEndSession(conversationId);
            }}
          >
            End session…
            <small id={NOTE_ID}>Asks first. Local History is kept.</small>
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Open state, focus and keys of a menu button. The menu closes when `owner` (the conversation it
 * was opened for) changes, on a pointer press outside it, on Tab, and on Esc, which returns focus.
 * @param owner the value the open menu belongs to
 */
function useMenuButton(owner: string) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => setOpen(false), [owner]);

  useEffect(() => {
    if (!open) return undefined;
    const frame = requestAnimationFrame(() => menuRef.current?.querySelector<HTMLButtonElement>(ITEM_SELECTOR)?.focus());
    const closeOutside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && (menuRef.current?.contains(target) || triggerRef.current?.contains(target))) return;
      setOpen(false);
    };
    document.addEventListener(OUTSIDE_POINTER_EVENT, closeOutside);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener(OUTSIDE_POINTER_EVENT, closeOutside);
    };
  }, [open]);

  return {
    open,
    triggerRef,
    menuRef,
    toggle: () => setOpen((current) => !current),
    close: () => setOpen(false),
    onTriggerKey(event: KeyboardEvent<HTMLButtonElement>) {
      if (!opensMenu(event.key)) return;
      event.preventDefault();
      setOpen(true);
    },
    onMenuKey(event: KeyboardEvent<HTMLDivElement>) {
      if (event.key === MenuKey.ESCAPE) {
        // Handled here so the panel's own Esc (close the panel) does not run as well.
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      } else if (event.key === MenuKey.TAB) {
        setOpen(false);
      } else if (movesInMenu(event.key)) {
        event.preventDefault();
        moveFocus(menuRef.current, event.key);
      }
    },
  };
}

/**
 * Roving focus among the menu's items (`nextMenuIndex`).
 * @param menu the open menu, or null once it closed
 * @param key one of the keys `movesInMenu` accepts
 */
function moveFocus(menu: HTMLDivElement | null, key: string) {
  const items = [...(menu?.querySelectorAll<HTMLButtonElement>(ITEM_SELECTOR) ?? [])];
  const next = nextMenuIndex(items.findIndex((item) => item === document.activeElement), items.length, key);
  if (next >= 0) items[next].focus();
}
