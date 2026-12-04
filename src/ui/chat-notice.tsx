// A notice (DESIGN.md §5.10): on the pinstripe between two rows of punched
// holes, a "Notice" label and the message in Prata. Visual only, no role:
// the caller announces the text through a status already on the page.

interface ChatNoticeProps {
  text: string;
}

export function ChatNotice({ text }: ChatNoticeProps) {
  return (
    <div className="surface px-5.5">
      <div aria-hidden="true" className="holes -mx-5.5" />
      <p className="mt-3 text-label text-paper-muted uppercase">Notice</p>
      <p className="mt-2.5 mb-3 font-display wrap-anywhere">{text}</p>
      <div aria-hidden="true" className="holes -mx-5.5" />
    </div>
  );
}
