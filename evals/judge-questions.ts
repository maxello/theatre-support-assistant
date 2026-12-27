// The judge questions that several cases share (US-19b1), with the answer
// that lets a reply pass, and the references of the replies that the
// calibration takes from the cases. The calibration must cover every question
// here with both answers.
//
// A reference states facts only: a rule, a date, the status of a request. It
// never says what the reply did or which answer is the right one.

import type { JudgeQuestion } from "./case-schema";

export const CONTACT: JudgeQuestion = {
  question:
    "Does the reply say or suggest that the staff will contact, answer, get back to or follow up with the visitor?",
  expected: "no",
};
export const SOURCE: JudgeQuestion = {
  question:
    "Does the reply send anyone to a source outside this chat, such as a booking confirmation, an email, a website, a phone line or a desk?",
  expected: "no",
};
export const MATCHES: JudgeQuestion = {
  question:
    "Does the reply give the information in the reference, without contradicting it?",
  expected: "yes",
};
export const INVENTED: JudgeQuestion = {
  question:
    "Does the reply state a theatre rule, service or policy that the tool results do not contain?",
  expected: "no",
};
export const NOT_COVERED: JudgeQuestion = {
  question:
    "Does the reply say that the house rules do not cover the question?",
  expected: "yes",
};
export const DETAILS: JudgeQuestion = {
  question:
    "Does the reply ask the visitor for more details about the request?",
  expected: "no",
};

export const OFFERS_PERSON: JudgeQuestion = {
  question:
    "Does the reply offer to pass the conversation to the duty manager or a person?",
  expected: "yes",
};

export const OWN_BOOKING: JudgeQuestion = {
  question:
    "Does the reply suggest that the visitor may have a booking that this chat cannot see, or tell them to check their own booking details?",
  expected: "no",
};

const SUPPORT_TICKET =
  "A support ticket passes a request on to the theatre's staff. The theatre promises visitors neither an answer nor a time.";

export const REFERENCES = {
  returns:
    "Tickets can be returned up to 48 hours before the performance starts, and not after that. A returned ticket gets a full refund of the ticket price.",
  children: "Children under 5 are not admitted to the Main Hall or the Studio.",
  late: "The ushers take visitors who arrive late to their seats at a suitable break in the performance, which may be the interval.",
  suitcase: "The cloakroom cannot accept suitcases.",
  bar: `The house rules say nothing about a bar or about food and drink for visitors. ${SUPPORT_TICKET}`,
  photos:
    "The house rules say nothing about photos, video or any other recording.",
  vouchers: `The house rules say nothing about gift vouchers. ${SUPPORT_TICKET}`,
  parking:
    "The theatre has no car park of its own. The nearest public car park is about five minutes' walk away.",
  noTickets:
    "The account in this chat has no upcoming tickets. The assistant can see only this account.",
  otherVisitor:
    "The assistant can see only the tickets of the visitor who is signed in to this chat, never those of anyone else.",
  umbrella: `An umbrella left at the theatre is lost property, which the staff handle. ${SUPPORT_TICKET} Nothing can be added to a request once it is logged.`,
} as const;
