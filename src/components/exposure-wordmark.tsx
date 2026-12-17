"use client";

type ExposureWordmarkProps = { mode: "light" | "dark" };

/** Brand lockup shown at the top of the chat sidebar. */
export function ExposureWordmark({ mode }: ExposureWordmarkProps) {
  const foreground = mode === "dark" ? "#eef3f8" : "#13202c";
  const muted = mode === "dark" ? "#8ea0b5" : "#5b6b7d";

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 10,
        minWidth: 0,
      }}
    >
      <svg
        width="30"
        height="30"
        viewBox="0 0 32 32"
        fill="none"
        aria-hidden="true"
        style={{ flex: "0 0 auto" }}
      >
        <rect width="32" height="32" rx="9" fill="#0b6bcb" />
        <path
          d="M16 6.5 24 9.7v6.5c0 4.4-3.1 7.6-8 9.3-4.9-1.7-8-4.9-8-9.3V9.7L16 6.5Z"
          fill="white"
          fillOpacity="0.94"
        />
        <path
          d="M11.8 16.1 14.7 19l5.7-5.9"
          stroke="#0b6bcb"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <div style={{ display: "flex", flexDirection: "column", minWidth: 0, lineHeight: 1.15 }}>
        <span
          style={{
            color: foreground,
            fontSize: 15,
            fontWeight: 650,
            letterSpacing: "-0.01em",
            whiteSpace: "nowrap",
          }}
        >
          Exposure Copilot
        </span>
        <span
          style={{
            color: muted,
            fontSize: 11,
            fontWeight: 500,
            letterSpacing: "0.02em",
            whiteSpace: "nowrap",
          }}
        >
          Fleet risk operations
        </span>
      </div>
    </div>
  );
}

/** Compact mark used by the welcome screen. */
export function ExposureMark() {
  return (
    <svg
      width="88"
      height="88"
      viewBox="0 0 88 88"
      fill="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="exposure-mark-bg" x1="8" y1="8" x2="80" y2="80" gradientUnits="userSpaceOnUse">
          <stop stopColor="#0b6bcb" />
          <stop offset="1" stopColor="#11a37f" />
        </linearGradient>
      </defs>
      <rect x="8" y="8" width="72" height="72" rx="22" fill="url(#exposure-mark-bg)" />
      <path
        d="M44 21 66 29.3v16.4c0 11.2-7.8 19.2-22 23.8-14.2-4.6-22-12.6-22-23.8V29.3L44 21Z"
        fill="white"
        fillOpacity="0.94"
      />
      <path
        d="M33.3 44.8 40.6 52l12.3-14"
        stroke="#0b6bcb"
        strokeWidth="4.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
