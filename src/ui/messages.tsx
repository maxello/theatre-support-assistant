// The message parts of a conversation (DESIGN.md §5.11, §5.14, §5.15),
// shared by the chat and the operator panel: the customer on the right with
// a rule on its right edge, staff (Box office, Duty manager) on the left
// with no frame. Every message has a visible label in label style; the
// panel adds the time ("Customer · HH:MM") and extras under the text. Text
// is React text, line breaks kept.

import type { ReactNode, Ref } from "react";

const label = "text-label text-paper-muted uppercase";
const messageText = "mt-1 whitespace-pre-wrap wrap-anywhere";

const labelText = (text: string, time?: string) =>
  time === undefined ? text : `${text} · ${time}`;

interface MessageProps {
  label: string;
  // HH:MM, added to the label (the operator panel).
  time?: string;
  text: string;
  // Extras under the text: cards, citations, tool calls, notes.
  children?: ReactNode;
  ref?: Ref<HTMLLIElement>;
}

export function CustomerMessage({
  label: speaker,
  time,
  text,
  children,
  ref,
}: MessageProps) {
  return (
    <li
      ref={ref}
      className="max-w-xl self-end border-r border-paper-muted pr-3 text-right"
    >
      <p className={label}>{labelText(speaker, time)}</p>
      <p className={messageText}>{text}</p>
      {children}
    </li>
  );
}

export function StaffMessage({
  label: speaker,
  time,
  text,
  children,
  ref,
  wide = false,
}: MessageProps & {
  // A reply with cards takes the full width up to its cap: the card's
  // container query measures the card, which has no width of its own.
  wide?: boolean;
}) {
  return (
    <li
      ref={ref}
      className={wide ? "w-full max-w-2xl self-start" : "max-w-2xl self-start"}
    >
      <p className={label}>{labelText(speaker, time)}</p>
      <p className={messageText}>{text}</p>
      {children}
    </li>
  );
}
