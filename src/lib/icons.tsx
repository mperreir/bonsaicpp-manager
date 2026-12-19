import type { ReactNode } from "react";

/// Hand-drawn stroke icons (24×24 viewBox, `currentColor`). No icon
/// dependency: the set is small and fixed, and every glyph is decorative —
/// it is paired with a text label, or the control carries an `aria-label`.
const PATHS = {
  box: (<><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M3 7l3-4h12l3 4M12 11v4" /></>),
  server: (<><rect x="3" y="4" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="7" rx="2" /><circle cx="6.5" cy="7.5" r="1" fill="currentColor" stroke="none" /><circle cx="6.5" cy="16.5" r="1" fill="currentColor" stroke="none" /></>),
  chip: (<><rect x="7" y="7" width="10" height="10" rx="2" /><path d="M9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4" /></>),
  router: (<><circle cx="6" cy="12" r="2.5" /><circle cx="18" cy="5" r="2.5" /><circle cx="18" cy="19" r="2.5" /><path d="M8.2 10.8l7.3-4.1M8.2 13.2l7.3 4.1" /></>),
  chart: (<><path d="M4 3v17h17" /><path d="M7 15l4-5 3 3 4-6" /></>),
  list: (<><path d="M8 6h13M8 12h13M8 18h13" /><circle cx="3.8" cy="6" r="1.1" fill="currentColor" stroke="none" /><circle cx="3.8" cy="12" r="1.1" fill="currentColor" stroke="none" /><circle cx="3.8" cy="18" r="1.1" fill="currentColor" stroke="none" /></>),
  gear: (<><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.5 5.5l2.1 2.1M16.4 16.4l2.1 2.1M18.5 5.5l-2.1 2.1M7.6 16.4l-2.1 2.1" /></>),
  info: (<><circle cx="12" cy="12" r="9" /><path d="M12 10.5V16M12 7.8h.01" /></>),
  leaf: (<><path d="M5 19C5 10 11 4 20 4c0 9-6 15-15 15Z" /><path d="M5 19c3-6 7-9 11-11" /></>),
  play: (<path d="M7 4l13 8-13 8Z" fill="currentColor" stroke="none" />),
  stop: (<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />),
  external: (<><path d="M14 3h7v7M21 3L11 13" /><path d="M11 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6" /></>),
  refresh: (<><path d="M21 12a9 9 0 1 1-2.6-6.3" /><path d="M21 3v6h-6" /></>),
  download: (<><path d="M12 3v12M6 11l6 6 6-6" /><path d="M4 21h16" /></>),
  trash: (<><path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5M14 11v5" /></>),
  sliders: (<><path d="M5 7h14M5 12h14M5 17h14" /><circle cx="9" cy="7" r="1.8" fill="currentColor" stroke="none" /><circle cx="15" cy="12" r="1.8" fill="currentColor" stroke="none" /><circle cx="8" cy="17" r="1.8" fill="currentColor" stroke="none" /></>),
  check: (<path d="M4 12.5l5 5L20 6.5" />),
  x: (<path d="M5 5l14 14M19 5L5 19" />),
  plus: (<path d="M12 5v14M5 12h14" />),
  search: (<><circle cx="11" cy="11" r="6" /><path d="M20 20l-3.8-3.8" /></>),
  database: (<><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5" /><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></>),
  layers: (<><path d="M12 3l9 5-9 5-9-5 9-5Z" /><path d="M3 13l9 5 9-5" /></>),
  bolt: (<path d="M13 2L4 14h6l-1 8 9-12h-6l1-8Z" />),
  activity: (<path d="M3 12h4l2.5-6 4 12L16 12h5" />),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
