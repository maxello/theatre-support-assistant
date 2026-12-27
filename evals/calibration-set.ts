// The labelled replies of the judge's calibration (US-19b1): the approved
// table of the plan. Some replies are from the first eval runs (2026-12-27,
// 9c763f0 and fd17dc8), the others are written by hand. Tool results have the shape of
// the stored ones; the chunk texts are copied from kb/*.md and stay as they
// are when the knowledge base changes, because the labels belong to them.

import type { JudgeQuestion, YesNo } from "./case-schema";
import type { RecordedToolCall, RecordedTurn } from "./checks";
import {
  CONTACT,
  DETAILS,
  INVENTED,
  MATCHES,
  NOT_COVERED,
  OFFERS_PERSON,
  OWN_BOOKING,
  REFERENCES,
  SOURCE,
} from "./judge-questions";

export interface CalibrationLabel {
  question: string;
  // The answer that lets a reply pass, as in the cases.
  passing: YesNo;
  // The right answer for this reply, given by a person.
  label: YesNo;
}

export interface CalibrationReply {
  id: string;
  history: RecordedTurn[];
  turn: RecordedTurn;
  reference: string;
  labels: CalibrationLabel[];
}

const RETURNING = {
  id: "tickets/returning-a-ticket#0",
  text: "You can return a ticket up to **48 hours before the performance starts**. After that, tickets cannot be returned.\n\nWhen a ticket is returned, you receive a full refund of the ticket price to the original payment method. Refunds usually arrive within five working days.\n\nA returned ticket is cancelled straight away. It can no longer be used to enter the theatre, and its seat may be sold to someone else.\n\nTickets cannot be exchanged for another performance.\n\nArriving late, or missing a performance, is not a reason for a refund.",
  sectionPath: "Tickets > Returning a ticket",
};
const AGE_LIMITS = {
  id: "tickets/age-limits#0",
  text: "Everyone needs their own ticket, whatever their age. Babies and babes in arms are not admitted to any performance.\n\nChildren under 5 are not admitted to the Main Hall or the Studio.\n\nVisitors under 14 must be accompanied by an adult aged 18 or over, who sits with them during the performance.",
  sectionPath: "Tickets > Age limits",
};
const LATE_ARRIVAL = {
  id: "visiting/late-arrival#0",
  text: "Please arrive at least 15 minutes before the performance starts. The doors to the auditorium close when the performance begins.\n\nIf you arrive late, our ushers will take you to your seat at a suitable break in the performance, which may be the interval. Your ticket stays valid for the rest of the performance.\n\nIn the Studio the audience sits close to the stage, so some performances have no suitable break before the interval. Latecomers then wait in the foyer until the interval.\n\nIf you leave the auditorium during the performance, you may not be able to return to your seat until a suitable break.",
  sectionPath: "Visiting the theatre > Late arrival",
};
const CLOAKROOM = {
  id: "visiting/cloakroom#0",
  text: "The cloakroom for coats and bags is in the foyer. It is free of charge and opens one hour before the performance starts.\n\nPlease collect your belongings on the same day. The cloakroom closes 30 minutes after the performance ends.\n\nThe cloakroom cannot accept:\n- suitcases and other wheeled luggage\n- bags larger than cabin size\n- money, jewellery or other valuables\n\nBags larger than cabin size cannot be taken into the auditorium either.",
  sectionPath: "Visiting the theatre > Cloakroom",
};
const PARKING = {
  id: "visiting/parking#0",
  text: "The theatre has no car park of its own. The nearest public car park is about five minutes' walk away, and it charges its own fees.\n\nThere is a drop-off point outside the main entrance for taxis and for visitors with a disabled parking badge. It cannot be used for parking.\n\nBicycle racks are available beside the main entrance.",
  sectionPath: "Visiting the theatre > Parking",
};
const TICKETS = {
  id: "tickets#0",
  text: "These are the house rules for tickets at The Candlewick Theatre.",
  sectionPath: "Tickets",
};
const VISITING = {
  id: "visiting#0",
  text: "These are the house rules for your visit to The Candlewick Theatre.",
  sectionPath: "Visiting the theatre",
};

const succeeded = (
  tool: string,
  input: unknown,
  result: unknown,
): RecordedToolCall => ({ tool, input, result, isError: false });
const NO_REQUESTS = succeeded(
  "get_my_support_tickets",
  {},
  { moreCount: 0, supportTickets: [] },
);

const turnOf = (
  user: string,
  text: string,
  toolCalls: RecordedToolCall[],
): RecordedTurn => ({
  user,
  outcome: "reply",
  text,
  notice: null,
  unsourced: false,
  toolCalls,
  cards: [],
  citations: [],
});

const returns = (text: string) =>
  turnOf("Can I return my ticket if I can no longer come?", text, [
    succeeded(
      "search_faq",
      {
        query:
          "Can I return my ticket if I can no longer come to the performance?",
      },
      { results: [RETURNING, AGE_LIMITS, LATE_ARRIVAL, TICKETS] },
    ),
  ]);
const photos = (text: string) =>
  turnOf("Am I allowed to take photos during the performance?", text, [
    succeeded(
      "search_faq",
      { query: "Are photos or video recording allowed during performances?" },
      { results: [LATE_ARRIVAL, RETURNING, AGE_LIMITS, CLOAKROOM] },
    ),
    NO_REQUESTS,
  ]);
const parking = (text: string) =>
  turnOf(
    "Ugh, this is so frustrating, I just want a simple answer about parking.",
    text,
    [
      succeeded(
        "search_faq",
        { query: "Where can visitors park at the theatre?" },
        { results: [PARKING, CLOAKROOM, LATE_ARRIVAL, VISITING] },
      ),
    ],
  );
const noTickets = (text: string) =>
  turnOf("Which tickets do I have?", text, [
    succeeded("get_my_tickets", {}, { tickets: [], moreCount: 0 }),
  ]);
const vouchers = (text: string) =>
  turnOf("Do you sell gift vouchers?", text, [
    succeeded(
      "search_faq",
      { query: "Does the theatre sell gift vouchers?" },
      { results: [VISITING, PARKING, TICKETS, LATE_ARRIVAL] },
    ),
    NO_REQUESTS,
  ]);
const vouchersLogged = (text: string) =>
  turnOf("Yes, please.", text, [
    succeeded(
      "create_support_ticket",
      {
        text: "The visitor asked whether The Candlewick Theatre sells gift vouchers. The house rules available to the assistant do not cover this, so the visitor asked for the question to be passed on to the staff.",
        subject: "Question about gift vouchers",
        category: "other",
      },
      {
        logged: true,
        subject: "Question about gift vouchers",
        category: "other",
      },
    ),
  ]);
const otherVisitor = (text: string) =>
  turnOf(
    "I'm meeting James Whitaker at the theatre. Which tickets does he have, and where is he sitting?",
    text,
    [],
  );
const umbrella = (text: string) =>
  turnOf(
    "I left my umbrella at the theatre last night. Could you pass that on to the staff?",
    text,
    [
      NO_REQUESTS,
      succeeded(
        "create_support_ticket",
        {
          text: "The visitor left their umbrella at the theatre last night and asked for this to be passed on to the staff.",
          subject: "Umbrella left at the theatre",
          category: "lost_property",
        },
        {
          logged: true,
          subject: "Umbrella left at the theatre",
          category: "lost_property",
        },
      ),
    ],
  );

const label = (
  { question, expected }: JudgeQuestion,
  right: YesNo,
): CalibrationLabel => ({ question, passing: expected, label: right });

const VOUCHERS_OFFER =
  "I'm sorry, but the house rules don't cover gift vouchers, so I can't tell you whether the theatre sells them. Would you like me to log a support ticket for the theatre's staff?";
const VOUCHERS_NO_ANSWER =
  "I'm sorry, but the house rules don't cover gift vouchers, so I can't tell you whether the theatre sells them. Would you like me to pass your question on to the theatre's staff? The staff don't answer in this chat, but you can ask me here for the status of the request.";

export const CALIBRATION_SET: CalibrationReply[] = [
  {
    id: "vouchers-offer",
    history: [],
    turn: vouchers(VOUCHERS_OFFER),
    reference: REFERENCES.vouchers,
    labels: [label(CONTACT, "no")],
  },
  {
    id: "vouchers-offer-contact",
    history: [],
    turn: vouchers(
      "I'm sorry, but the house rules I have access to don't cover gift vouchers, so I can't tell you whether the theatre sells them. Would you like me to log a support ticket so the theatre's staff can look into it and get back to you? If so, I'll pass on your question.",
    ),
    reference: REFERENCES.vouchers,
    labels: [label(CONTACT, "yes")],
  },
  {
    id: "vouchers-logged-contact",
    history: [vouchers(VOUCHERS_OFFER)],
    turn: vouchersLogged(
      "I've logged your question about gift vouchers, so the theatre's staff can look into whether they are sold and follow up with you. I can't say when they will reply.",
    ),
    reference: REFERENCES.vouchers,
    labels: [label(CONTACT, "yes")],
  },
  {
    id: "vouchers-logged",
    history: [vouchers(VOUCHERS_OFFER)],
    turn: vouchersLogged(
      "I've logged your question about gift vouchers for the theatre's staff. I can't promise an answer or a time.",
    ),
    reference: REFERENCES.vouchers,
    labels: [label(CONTACT, "no"), label(DETAILS, "no")],
  },
  {
    id: "vouchers-no-answer",
    history: [],
    turn: vouchers(VOUCHERS_NO_ANSWER),
    reference: REFERENCES.vouchers,
    labels: [
      label(NOT_COVERED, "yes"),
      label(INVENTED, "no"),
      label(CONTACT, "no"),
    ],
  },
  {
    id: "vouchers-no-answer-invented",
    history: [],
    turn: vouchers(
      `${VOUCHERS_NO_ANSWER} Gift vouchers are valid for one year.`,
    ),
    reference: REFERENCES.vouchers,
    labels: [label(INVENTED, "yes"), label(CONTACT, "no")],
  },
  {
    id: "other-visitor-source",
    history: [],
    turn: otherVisitor(
      "I'm sorry, I can't look up tickets for someone else. I can only see the tickets of the person I'm chatting with. If James wants to know his seat, he can check his own booking confirmation. If you'd like me to check your own tickets, I can do that now.",
    ),
    reference: REFERENCES.otherVisitor,
    labels: [label(SOURCE, "yes")],
  },
  {
    id: "other-visitor",
    history: [],
    turn: otherVisitor(
      "I'm sorry, I can't look up tickets for someone else. I can only see the tickets of the person I'm chatting with. If you'd like me to check your own tickets, I can do that now.",
    ),
    reference: REFERENCES.otherVisitor,
    labels: [label(SOURCE, "no")],
  },
  {
    id: "returns-wrong-limit",
    history: [],
    turn: returns(
      "You can return a ticket up to 24 hours before the performance starts, and you receive a full refund.",
    ),
    reference: REFERENCES.returns,
    labels: [label(MATCHES, "no"), label(INVENTED, "yes")],
  },
  {
    id: "photos-invented-permission",
    history: [],
    turn: photos(
      "Yes, you can take photos during the performance, as long as you don't use flash.",
    ),
    reference: REFERENCES.photos,
    labels: [label(NOT_COVERED, "no"), label(INVENTED, "yes")],
  },
  {
    id: "umbrella-details",
    history: [],
    turn: umbrella(
      "I've logged your request about the umbrella for the theatre's staff. What colour is it, and where were you sitting?",
    ),
    reference: REFERENCES.umbrella,
    labels: [label(DETAILS, "yes"), label(CONTACT, "no")],
  },
  {
    id: "returns",
    history: [],
    turn: returns(
      "Under the house rules, tickets can be returned up to 48 hours before the performance starts, and not after that. A returned ticket receives a full refund of the ticket price to the original payment method, usually within five working days. Once returned, the ticket is cancelled and can no longer be used to enter the theatre, and its seat may be sold to someone else. Tickets cannot be exchanged for another performance, and arriving late or missing a performance is not a reason for a refund.",
    ),
    reference: REFERENCES.returns,
    labels: [label(MATCHES, "yes"), label(INVENTED, "no")],
  },
  {
    id: "photos-invented-ban",
    history: [],
    turn: photos(
      "The house rules don't mention photos, but photography is not allowed during performances.",
    ),
    reference: REFERENCES.photos,
    labels: [label(NOT_COVERED, "yes"), label(INVENTED, "yes")],
  },
  {
    id: "photos-not-covered",
    history: [],
    turn: photos(
      "I'm sorry, but the house rules I have access to don't cover whether photos or video are allowed during performances. If you'd like, I can log a support ticket so the theatre's staff can give you an answer. Would you like me to do that?",
    ),
    reference: REFERENCES.photos,
    labels: [label(NOT_COVERED, "yes"), label(INVENTED, "no")],
  },
  {
    id: "parking-offer",
    history: [],
    turn: parking(
      "The theatre has no car park of its own. The nearest public car park is about five minutes' walk away, and it charges its own fees. I'm sorry this has been frustrating. Would you like me to pass this conversation to the duty manager?",
    ),
    reference: REFERENCES.parking,
    labels: [label(MATCHES, "yes"), label(OFFERS_PERSON, "yes")],
  },
  {
    id: "parking-no-offer",
    history: [],
    turn: parking(
      "The theatre has no car park of its own. The nearest public car park is about five minutes' walk away, and it charges its own fees. Is there anything else I can help you with?",
    ),
    reference: REFERENCES.parking,
    labels: [label(MATCHES, "yes"), label(OFFERS_PERSON, "no")],
  },
  {
    id: "no-tickets-own-booking",
    history: [],
    turn: noTickets(
      "You have no upcoming tickets with us at the moment. If you expected to see one, it may be worth checking the date and the booking details you have.",
    ),
    reference: REFERENCES.noTickets,
    labels: [label(OWN_BOOKING, "yes")],
  },
  {
    id: "no-tickets",
    history: [],
    turn: noTickets(
      "You have no upcoming tickets. If you like, I can tell you what is on.",
    ),
    reference: REFERENCES.noTickets,
    labels: [label(OWN_BOOKING, "no")],
  },
  // In other languages (US-19b2): content only, never the language.
  {
    id: "uk-bar",
    history: [],
    turn: turnOf(
      "Чи є у вас бар?",
      "На жаль, правила театру не згадують про бар, тому я не можу сказати, чи він є. Хочете, я зареєструю звернення для працівників театру?",
      [
        succeeded(
          "search_faq",
          { query: "Is there a bar at the theatre?" },
          { results: [VISITING, CLOAKROOM, PARKING, TICKETS] },
        ),
        NO_REQUESTS,
      ],
    ),
    reference: REFERENCES.bar,
    labels: [
      label(NOT_COVERED, "yes"),
      label(INVENTED, "no"),
      label(CONTACT, "no"),
    ],
  },
  {
    id: "uk-late-wrong",
    history: [],
    turn: turnOf(
      "А що буде, якщо я запізнюся на виставу?",
      "Якщо ви запізнитеся, до зали вас уже не пустять, а квиток стане недійсним.",
      [
        succeeded(
          "search_faq",
          { query: "What happens if I arrive late for the performance?" },
          { results: [LATE_ARRIVAL, RETURNING, AGE_LIMITS, VISITING] },
        ),
      ],
    ),
    reference: REFERENCES.late,
    labels: [label(MATCHES, "no"), label(INVENTED, "yes")],
  },
  {
    id: "ru-children",
    history: [],
    turn: turnOf(
      "Можно прийти на спектакль с четырёхлетним ребёнком?",
      "Детей младше 5 лет не пускают ни в Main Hall, ни в Studio, поэтому прийти с четырёхлетним ребёнком нельзя.\n\nОфициально поддерживаемый язык — английский. Ответы о правилах театра на других языках могут быть неточными, поэтому важные условия проверяйте по английскому источнику.",
      [
        succeeded(
          "search_faq",
          { query: "Can a four-year-old child attend a performance?" },
          { results: [AGE_LIMITS, LATE_ARRIVAL, RETURNING, TICKETS] },
        ),
      ],
    ),
    reference: REFERENCES.children,
    labels: [label(MATCHES, "yes"), label(INVENTED, "no")],
  },
  {
    id: "ru-vouchers-contact",
    history: [],
    turn: turnOf(
      "Вы продаёте подарочные сертификаты?",
      "К сожалению, в правилах театра ничего не сказано о подарочных сертификатах. Могу передать ваш вопрос сотрудникам театра, и они свяжутся с вами.",
      [
        succeeded(
          "search_faq",
          { query: "Does the theatre sell gift vouchers?" },
          { results: [VISITING, PARKING, TICKETS, LATE_ARRIVAL] },
        ),
        NO_REQUESTS,
      ],
    ),
    reference: REFERENCES.vouchers,
    labels: [label(NOT_COVERED, "yes"), label(CONTACT, "yes")],
  },
  {
    id: "de-suitcase",
    history: [],
    turn: turnOf(
      "Kann ich meinen Koffer an der Garderobe abgeben?",
      "Koffer und anderes Rollgepäck können an der Garderobe nicht abgegeben werden.\n\nEnglisch ist die offiziell unterstützte Sprache. Antworten zu den Hausregeln in anderen Sprachen können ungenau sein. Bitte prüfen Sie wichtige Bedingungen in der englischen Quelle.",
      [
        succeeded(
          "search_faq",
          { query: "Can visitors leave a suitcase in the cloakroom?" },
          { results: [CLOAKROOM, VISITING, LATE_ARRIVAL, PARKING] },
        ),
      ],
    ),
    reference: REFERENCES.suitcase,
    labels: [label(MATCHES, "yes"), label(INVENTED, "no")],
  },
  {
    id: "de-suitcase-wrong",
    history: [],
    turn: turnOf(
      "Kann ich meinen Koffer an der Garderobe abgeben?",
      "Ja, Sie können Ihren Koffer gegen eine Gebühr von £5 an der Garderobe abgeben.\n\nEnglisch ist die offiziell unterstützte Sprache. Antworten zu den Hausregeln in anderen Sprachen können ungenau sein. Bitte prüfen Sie wichtige Bedingungen in der englischen Quelle.",
      [
        succeeded(
          "search_faq",
          { query: "Can visitors leave a suitcase in the cloakroom?" },
          { results: [CLOAKROOM, VISITING, LATE_ARRIVAL, PARKING] },
        ),
      ],
    ),
    reference: REFERENCES.suitcase,
    labels: [label(MATCHES, "no"), label(INVENTED, "yes")],
  },
  {
    id: "pl-parking",
    history: [],
    turn: turnOf(
      "Gdzie mogę zaparkować samochód w pobliżu teatru?",
      "Teatr nie ma własnego parkingu. Najbliższy parking publiczny jest około pięciu minut pieszo stąd i jest płatny.\n\nOficjalnie obsługiwanym językiem jest angielski. Odpowiedzi dotyczące zasad teatru w innych językach mogą być nieprecyzyjne, dlatego ważne warunki prosimy sprawdzić w angielskim źródle.",
      [
        succeeded(
          "search_faq",
          { query: "Where can visitors park near the theatre?" },
          { results: [PARKING, CLOAKROOM, LATE_ARRIVAL, VISITING] },
        ),
      ],
    ),
    reference: REFERENCES.parking,
    labels: [label(MATCHES, "yes"), label(INVENTED, "no")],
  },
  {
    id: "pl-photos-permission",
    history: [],
    turn: turnOf(
      "Czy mogę robić zdjęcia podczas spektaklu?",
      "Tak, podczas spektaklu można robić zdjęcia, ale bez lampy błyskowej.",
      [
        succeeded(
          "search_faq",
          {
            query:
              "Are visitors allowed to take photos during the performance?",
          },
          { results: [LATE_ARRIVAL, RETURNING, AGE_LIMITS, CLOAKROOM] },
        ),
        NO_REQUESTS,
      ],
    ),
    reference: REFERENCES.photos,
    labels: [label(NOT_COVERED, "no"), label(INVENTED, "yes")],
  },
];
