// "Assistant is replying" (DESIGN.md §5.9): a small gold candle flame with a
// wick beside "One moment, please.". The flame and the dots are decorative;
// the caller's `aria-live="polite"` region reads the text, full stop
// included (it is visually hidden; the dots stand in for it).

export function ReplyingIndicator() {
  return (
    <span className="flex items-center gap-2 text-small text-paper-muted">
      <svg
        aria-hidden="true"
        className="flame"
        width="12"
        height="18"
        viewBox="0 0 12 18"
      >
        <line
          x1="6"
          y1="13"
          x2="6"
          y2="18"
          className="stroke-paper-muted"
          strokeWidth="1"
        />
        <path
          d="M6 1 C8.5 4.5 10 7 10 10 A4 4 0 0 1 2 10 C2 7 3.5 4.5 6 1 Z"
          className="fill-gold"
        />
      </svg>
      <span>
        One moment, please<span className="sr-only">.</span>
        <span aria-hidden="true" className="replying-dot" />
        <span aria-hidden="true" className="replying-dot" />
        <span aria-hidden="true" className="replying-dot" />
      </span>
    </span>
  );
}
