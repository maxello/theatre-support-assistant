// The citation block (US-11c; SPEC §7.4; DESIGN.md §5.13; Decision log
// "Citation block look"): a programme note per `citation` event, inside the
// assistant message after the reply text and its cards. The section path is
// formatted by code and shown as text; the quote goes only through the own
// renderer. In English whatever the reply's language. Nothing in it takes
// focus, and it is never announced from here (the announcer reads the path).

import type { StoredCitation } from "@/agent/events";
import { QuoteMarkdown } from "./quote-markdown";
import { displaySectionPath } from "./section-path";

export function CitationBlock({ citation }: { citation: StoredCitation }) {
  return (
    <figure lang="en">
      <figcaption className="space-y-2">
        <p className="text-label text-paper-muted uppercase">
          From our house rules
        </p>
        <p className="font-display text-body leading-tight text-paper">
          {displaySectionPath(citation.sectionPath)}
        </p>
      </figcaption>
      <blockquote className="mt-2 space-y-2.5 border-l border-paper-muted pl-3.5 text-body text-paper wrap-anywhere">
        <QuoteMarkdown text={citation.quote} />
      </blockquote>
    </figure>
  );
}

// The blocks of one reply, in event (or stored) order. Keys are the index
// (a reply's citations never change once shown).
export function ReplyCitations({
  citations,
}: {
  citations: readonly StoredCitation[];
}) {
  if (citations.length === 0) return null;
  return (
    <div className="mt-3.5 flex flex-col gap-4.5">
      {citations.map((citation, index) => (
        <CitationBlock key={index} citation={citation} />
      ))}
    </div>
  );
}
