import type { ReactNode } from "react";

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2.2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

export const PlayIcon = () => (
  <Svg>
    <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" />
  </Svg>
);
export const PauseIcon = () => (
  <Svg>
    <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" />
  </Svg>
);
export const PrevChapterIcon = () => (
  <Svg>
    <path d="M6 6h2v12H6zM9.5 12 18 18V6z" fill="currentColor" />
  </Svg>
);
export const NextChapterIcon = () => (
  <Svg>
    <path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z" fill="currentColor" />
  </Svg>
);
export const RewindIcon = () => (
  <Svg>
    <path d="M11 18V6l-8.5 6zM20 18V6l-8.5 6z" fill="currentColor" />
  </Svg>
);
export const ForwardIcon = () => (
  <Svg>
    <path d="M4 18V6l8.5 6zM13 18V6l8.5 6z" fill="currentColor" />
  </Svg>
);
export const ChevronUpIcon = () => (
  <Svg>
    <path d="m6 15 6-6 6 6" {...stroke} />
  </Svg>
);
export const ChevronDownIcon = () => (
  <Svg>
    <path d="m6 9 6 6 6-6" {...stroke} />
  </Svg>
);
export const BackIcon = () => (
  <Svg>
    <path d="M15 5l-7 7 7 7" {...stroke} />
  </Svg>
);
export const LibraryIcon = () => (
  <Svg>
    <path d="M5 4v16M10 4v16M14.5 4.8l4.6 14.4" {...stroke} />
  </Svg>
);
export const PlusIcon = () => (
  <Svg>
    <path d="M12 5v14M5 12h14" {...stroke} />
  </Svg>
);
export const MinusIcon = () => (
  <Svg>
    <path d="M5 12h14" {...stroke} />
  </Svg>
);
export const DownloadIcon = () => (
  <Svg>
    <path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14" {...stroke} />
  </Svg>
);
export const CloseIcon = () => (
  <Svg>
    <path d="M6 6l12 12M18 6 6 18" {...stroke} />
  </Svg>
);
export const StarIcon = ({ filled }: { filled: boolean }) => (
  <Svg>
    <path
      d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinejoin="round"
    />
  </Svg>
);
export const SettingsIcon = () => (
  <Svg>
    <path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h11M19 17h1" {...stroke} />
    <circle cx="15" cy="7" r="2" {...stroke} />
    <circle cx="9" cy="12" r="2" {...stroke} />
    <circle cx="17" cy="17" r="2" {...stroke} />
  </Svg>
);
export const MoonIcon = () => (
  <Svg>
    <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" {...stroke} />
  </Svg>
);
