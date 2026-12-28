// Shared page header and section title. Polaris components everywhere; only
// the title sizes are larger than Polaris's defaults, the same on every page.

import type { ReactNode } from "react";

export function PageHeader({
  eyebrow,
  title,
  lead,
  aside,
}: {
  eyebrow?: string; // e.g. "Step 2 of 4"
  title: string;
  lead?: ReactNode;
  aside?: ReactNode; // a quiet action at the right, e.g. "Finish later"
}) {
  return (
    <div
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-end",
        gap: 16,
        padding: "8px 0 4px",
      }}
    >
      <div>
        {eyebrow ? (
          <div style={{ fontSize: 13, fontWeight: 600, color: "#616161" }}>
            {eyebrow}
          </div>
        ) : null}
        <h1
          style={{
            margin: eyebrow ? "6px 0 6px" : "0 0 6px",
            fontSize: 30,
            lineHeight: 1.2,
            fontWeight: 700,
            letterSpacing: "-0.02em",
          }}
        >
          {title}
        </h1>
        {lead ? (
          <p
            style={{
              margin: 0,
              fontSize: 16,
              lineHeight: 1.5,
              color: "#616161",
              maxWidth: "64ch",
            }}
          >
            {lead}
          </p>
        ) : null}
      </div>
      {aside ? <div style={{ flexShrink: 0 }}>{aside}</div> : null}
    </div>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <h2
      style={{
        margin: "0 0 4px",
        fontSize: 20,
        lineHeight: 1.3,
        fontWeight: 650,
        letterSpacing: "-0.01em",
      }}
    >
      {children}
    </h2>
  );
}
