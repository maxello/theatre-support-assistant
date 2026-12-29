"use client";

// The composer (DESIGN.md §5.11, §5.15): a pinstripe band with one row of
// holes along its top edge; inside, one framed slot with the textarea and
// "Send". The focus ring goes round the slot, not the textarea; a disabled
// field turns the frame dashed. The field grows with its text up to six
// lines, then scrolls. Enter sends, Shift+Enter adds a line; the caller's
// onSubmit guards whether a send may run. Shared by the chat and the
// operator panel (Decision log "US-17b preview fixes" (1), (4)).

import {
  useEffect,
  useLayoutEffect,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";

// The message field grows with its text up to this many lines, then scrolls
// (DESIGN.md §5.11).
const MAX_INPUT_LINES = 6;

// Fits the field's height to its text: from its starting rows up to
// MAX_INPUT_LINES, measured from its own line height and padding. Below the
// cap it never scrolls, so no scrollbar shows for a fraction of a pixel.
function fitInput(input: HTMLTextAreaElement) {
  const style = getComputedStyle(input);
  // Rounded up: scrollHeight is a whole number, so text of exactly six lines
  // must not count as overflowing a fractional cap.
  const max = Math.ceil(
    parseFloat(style.lineHeight) * MAX_INPUT_LINES +
      parseFloat(style.paddingTop) +
      parseFloat(style.paddingBottom),
  );
  input.style.height = "auto";
  const full = input.scrollHeight;
  input.style.height = `${Math.min(full, max)}px`;
  input.style.overflowY = full > max ? "auto" : "hidden";
}

interface ComposerProps {
  inputId: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  label: string;
  // A visible label in label style (the panel), as an h3 when `labelHeading`;
  // otherwise visually hidden inside the slot (the chat).
  labelVisible?: boolean;
  labelHeading?: boolean;
  placeholder: string;
  maxLength: number;
  rows?: number;
  value: string;
  onChange: (value: string) => void;
  // A send from the button or Enter; the caller decides whether it runs.
  onSubmit: () => void;
  inputDisabled?: boolean;
  sendDisabled?: boolean;
  // The textarea's (and Send's, with `describeSend`) description.
  describedBy?: string;
  describeSend?: boolean;
  sendId?: string;
  // Above the label and slot (the chat's indicator, announcer, statuses).
  children?: ReactNode;
  // Under the slot (the panel's counter and limit note).
  afterSlot?: ReactNode;
  // Fills its container (the panel's ticket column); otherwise the chat's
  // centred column.
  wide?: boolean;
  className?: string;
  ref?: Ref<HTMLDivElement>;
}

// Label style: Inter 600 (an h3 would take Prata from the base layer).
const labelStyle = "text-label text-paper-muted uppercase";

export function Composer({
  inputId,
  inputRef,
  label,
  labelVisible = false,
  labelHeading = false,
  placeholder,
  maxLength,
  rows = 2,
  value,
  onChange,
  onSubmit,
  inputDisabled = false,
  sendDisabled = false,
  describedBy,
  describeSend = false,
  sendId,
  children,
  afterSlot,
  wide = false,
  className,
  ref,
}: ComposerProps) {
  // On every change of the text, typing and clearing after a send alike.
  useLayoutEffect(() => {
    if (inputRef.current) fitInput(inputRef.current);
  }, [value, inputRef]);

  // The text wraps differently at another width (a rotated phone, a resized
  // window). Only the width counts: fitInput itself changes the height.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    let width = input.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const next = input.getBoundingClientRect().width;
      if (next === width) return;
      width = next;
      fitInput(input);
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [inputRef]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      onSubmit();
    }
  }

  const visibleLabel = labelVisible ? (
    <label htmlFor={inputId}>{label}</label>
  ) : null;

  return (
    <div ref={ref} className={className ? `surface ${className}` : "surface"}>
      <div aria-hidden="true" className="holes" />
      <div
        className={`${wide ? "" : "mx-auto max-w-5xl "}w-full px-4 pt-2.5 pb-4`}
      >
        {children}
        {visibleLabel &&
          (labelHeading ? (
            <h3 className={`font-sans ${labelStyle}`}>{visibleLabel}</h3>
          ) : (
            <p className={labelStyle}>{visibleLabel}</p>
          ))}
        <form
          onSubmit={handleSubmit}
          className="mt-2 flex items-end gap-2 border border-paper-muted bg-curtain has-[textarea:disabled]:border-dashed py-1.5 pr-1.5 pl-3 has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-3 has-[textarea:focus-visible]:outline-paper"
        >
          {!labelVisible && (
            <label htmlFor={inputId} className="sr-only">
              {label}
            </label>
          )}
          <textarea
            id={inputId}
            ref={inputRef}
            rows={rows}
            maxLength={maxLength}
            disabled={inputDisabled}
            aria-describedby={describedBy}
            placeholder={placeholder}
            value={value}
            onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
              onChange(event.target.value)
            }
            onKeyDown={handleKeyDown}
            className="min-w-0 flex-1 resize-none overflow-y-hidden border-0 bg-transparent py-1.5 text-body text-paper placeholder:text-paper-muted focus-visible:outline-none disabled:cursor-not-allowed"
          />
          <button
            type="submit"
            id={sendId}
            disabled={sendDisabled}
            aria-describedby={describeSend ? describedBy : undefined}
          >
            Send
          </button>
        </form>
        {afterSlot}
      </div>
    </div>
  );
}
