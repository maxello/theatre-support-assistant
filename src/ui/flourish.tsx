// The gilt flourish (DESIGN.md §5.5): at most once per card, under the
// title. Decorative.

export function Flourish() {
  return (
    <svg className="orn" viewBox="0 0 150 14" aria-hidden="true">
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      >
        <path d="M4 7H58M92 7H146" />
        <path d="M58 7c4 0 6-5 10-5s5 5 7 5s3-5 7-5s6 5 10 5" />
        <path d="M58 7c4 0 6 5 10 5s5-5 7-5s3 5 7 5s6-5 10-5" />
      </g>
      <circle cx="75" cy="7" r="1.6" fill="currentColor" />
    </svg>
  );
}
