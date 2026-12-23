// The error recipe (DESIGN.md §5.10): a double frame, both lines inside the
// box, a plain sentence in Inter 600 and, when the request can be repeated,
// "Try again". Shared by the chat, the seat details and the operator panel.
// The chat keeps its own always-present status around it, the seat details
// are a live region themselves; the panel passes role="status".

interface ErrorFrameProps {
  text: string;
  onRetry?: () => void;
  retryDisabled?: boolean;
  role?: "status";
}

export function ErrorFrame({
  text,
  onRetry,
  retryDisabled = false,
  role,
}: ErrorFrameProps) {
  return (
    <div
      role={role}
      className="flex flex-col items-start gap-3 border border-paper-muted p-5 outline-1 -outline-offset-5 outline-paper-muted"
    >
      <p className="font-semibold">{text}</p>
      {onRetry && (
        <button type="button" disabled={retryDisabled} onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}
