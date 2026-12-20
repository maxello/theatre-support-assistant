// Fallback texts (SPEC §5.3, §9.1): every way a turn can end badly ends in
// one of these, in the box-office tone. No action the agent cannot take is
// offered: a support ticket (US-15a). A handoff is never offered here: the
// prompt decides when (US-16a). Fixed English.

export const FALLBACK = {
  iterationLimit:
    "I'm sorry, I couldn't get to the bottom of that just now. Would you like me to log a support ticket for our staff, or could you try asking in a different way?",
  refusal:
    "I'm afraid I can't help with that here. Is there anything about our performances or your tickets I can help with?",
  tooLong:
    "I'm sorry, my answer ran on too long. Could you ask me again, perhaps a little more narrowly?",
  generic:
    "I'm sorry, something went wrong on our side. Please try again in a moment.",
} as const;

// Instead of any fallback when a support ticket was logged in the turn
// (create_support_ticket's `fallbackAfterSuccess`).
export const TICKET_LOGGED_FALLBACK =
  "I've logged a support ticket for our staff, but I couldn't finish the rest of my reply. There is no need to send that request again.";

// Tool results for the model: generic, never a stack or a database message.
export const TOOL_ERROR = {
  invalidInput: "The tool input was not valid.",
  failed: "The tool could not complete this request.",
} as const;

// The `error` event: only when the reply cannot be saved or the
// conversation is not found.
export const ERROR_MESSAGE =
  "I'm sorry, something went wrong on our side. Please try again in a moment.";
