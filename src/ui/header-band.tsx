// The header band (DESIGN.md §5.11, §5.15): a pinstripe band with one row
// of holes along its bottom edge. Left: a label above a name in Prata;
// right: the actions. Shared by the chat and the operator panel, so the two
// tabs read as one application (Decision log "US-17b preview fixes" (1)).

import type { ReactNode, Ref } from "react";

interface HeaderBandProps {
  label: string;
  name: string;
  // The actions on the right; the row wraps on narrow screens.
  children: ReactNode;
  className?: string;
  ref?: Ref<HTMLElement>;
}

export function HeaderBand({
  label,
  name,
  children,
  className,
  ref,
}: HeaderBandProps) {
  return (
    <header
      ref={ref}
      className={className ? `surface ${className}` : "surface"}
    >
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-x-3.5 gap-y-2 px-4 pt-3.5 pb-3">
        <div className="mr-auto grid gap-0.5">
          <p className="text-label text-paper-muted uppercase">{label}</p>
          <p className="font-display text-heading">{name}</p>
        </div>
        {children}
      </div>
      <div aria-hidden="true" className="holes" />
    </header>
  );
}
