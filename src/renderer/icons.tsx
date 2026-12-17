import type { ReactNode, SVGProps } from "react";

/**
 * 16px stroke icons from the Hearth Balloon set.
 * Only the controls the current panel already has are included.
 */
const ICONS = {
  history: (
    <>
      <path d="M2.5 8a5.5 5.5 0 1 0 1.7-4" />
      <path d="M2.5 2.5v2.5H5" />
      <path d="M8 5v3l2 1.5" />
    </>
  ),
  close: <path d="m4 4 8 8M12 4l-8 8" />,
  search: (
    <>
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3.5 3.5" />
    </>
  ),
  plus: <path d="M8 3v10M3 8h10" />,
  /** The header's Dock button (docs/interface.md 6.12). */
  pin: (
    <>
      <path d="M10 2.5 13.5 6l-2.5 1-2.6 2.6.3 2.9L4.5 8.3l2.9.3L10 6z" />
      <path d="m6.2 9.8-3.2 3.2" />
    </>
  ),
  /** Three dots: the header's overflow menu. */
  more: (
    <>
      <circle cx="3.5" cy="8" r="0.6" />
      <circle cx="8" cy="8" r="0.6" />
      <circle cx="12.5" cy="8" r="0.6" />
    </>
  ),
  copy: (
    <>
      <rect x="5" y="5" width="8.5" height="8.5" rx="1.5" />
      <path d="M11 3.5V3a1 1 0 0 0-1-1H3.5a1 1 0 0 0-1 1v6.5a1 1 0 0 0 1 1H4" />
    </>
  ),
  warning: (
    <>
      <path d="M8 2 1.5 13.5h13z" />
      <path d="M8 6.5v3" />
      <path d="M8 11.6v.1" />
    </>
  ),
  terminal: (
    <>
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
      <path d="M4.5 6l2 2-2 2" />
      <path d="M8.5 10.5h3" />
    </>
  ),
  folder: <path d="M1.8 4.2a1 1 0 0 1 1-1h3.4l1.5 1.6h5.5a1 1 0 0 1 1 1v6.4a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z" />,
  send: <path d="m2.5 8 11-5-4.5 10.5-2-4.5z" />,
  stop: <rect x="4" y="4" width="8" height="8" rx="1.5" />,
  expand: (
    <>
      <path d="M9 2.5h4.5V7" />
      <path d="M13.5 2.5 7.5 8.5" />
      <path d="M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" />
    </>
  ),
  settings: (
    <>
      <path d="M6.6 1.8h2.8l.4 1.4 1.2.6 1.3-.5 1.4 2.4-1 1 .1 1.4 1 1-1.4 2.4-1.3-.5-1.2.6-.4 1.4H6.6l-.4-1.4-1.2-.6-1.3.5-1.4-2.4 1-1-.1-1.4-1-1 1.4-2.4 1.3.5 1.2-.6z" />
      <circle cx="8" cy="8" r="2" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, className, ...props }: { name: IconName } & Omit<SVGProps<SVGSVGElement>, "name">) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      focusable="false"
      {...props}
      className={className ? `dp-icon ${className}` : "dp-icon"}
    >
      {ICONS[name]}
    </svg>
  );
}
