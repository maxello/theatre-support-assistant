// The hint group (DESIGN.md §5.14): on the dark page, no pinstripe, no
// fill, no gold; a 1px paper-muted rule on its left edge, 14px left
// padding, parts 12px apart. Holds the chat's waiting message and demo hint
// and the operator panel's return hint.

import type { ReactNode } from "react";

interface HintGroupProps {
  children: ReactNode;
  // The panel's return hint is a status; the chat's group is not.
  role?: "status";
}

export function HintGroup({ children, role }: HintGroupProps) {
  return (
    <div
      role={role}
      className="max-w-2xl space-y-3 self-start border-l border-paper-muted pl-3.5"
    >
      {children}
    </div>
  );
}
