// A citation's section path (US-11c; DESIGN.md §5.13): `sectionPath` is the
// heading path joined with " > " (US-11b). Code formats it: shown with " · ",
// announced with ", " (a screen reader may read "·" aloud). The parts stay
// text.

const parts = (path: string) => path.split(" > ").map((part) => part.trim());

export const displaySectionPath = (path: string): string =>
  parts(path).join(" · ");

export const spokenSectionPath = (path: string): string =>
  parts(path).join(", ");
