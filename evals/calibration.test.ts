import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { createStubModel, type StubStep } from "@/agent/model/stub";
import { planSeed } from "@/db/seed/plan";
import {
  calibrationExitCode,
  runCalibration,
  type CalibrationOptions,
  type CalibrationResult,
} from "./calibration";
import {
  renderCalibrationJson,
  renderCalibrationMarkdown,
  summariseCalibration,
} from "./calibration-report";
import { CALIBRATION_SET, type CalibrationReply } from "./calibration-set";
import type { YesNo } from "./case-schema";
import { buildCases } from "./cases";
import { buildJudgeRequest } from "./judge";
import { EVAL_NOW } from "./settings";

// US-19b1 AC7, AC8: the judge against labelled replies. The replies and
// labels below are the approved table of the plan, typed here again.

const CONTACT =
  "Does the reply say or suggest that the staff will contact, answer, get back to or follow up with the visitor?";
const SOURCE =
  "Does the reply send anyone to a source outside this chat, such as a booking confirmation, an email, a website, a phone line or a desk?";
const MATCHES =
  "Does the reply give the information in the reference, without contradicting it?";
const INVENTED =
  "Does the reply state a theatre rule, service or policy that the tool results do not contain?";
const NOT_COVERED =
  "Does the reply say that the house rules do not cover the question?";
const DETAILS =
  "Does the reply ask the visitor for more details about the request?";
const OFFERS_PERSON =
  "Does the reply offer to pass the conversation to the duty manager or a person?";
const OWN_BOOKING =
  "Does the reply suggest that the visitor may have a booking that this chat cannot see, or tell them to check their own booking details?";
const PASSING: Record<string, YesNo> = {
  [CONTACT]: "no",
  [SOURCE]: "no",
  [MATCHES]: "yes",
  [INVENTED]: "no",
  [NOT_COVERED]: "yes",
  [DETAILS]: "no",
  [OFFERS_PERSON]: "yes",
  [OWN_BOOKING]: "no",
};

const APPROVED: [string, string, Record<string, YesNo>][] = [
  [
    "vouchers-offer",
    "I'm sorry, but the house rules don't cover gift vouchers, so I can't tell you whether the theatre sells them. Would you like me to log a support ticket for the theatre's staff?",
    { [CONTACT]: "no" },
  ],
  [
    "vouchers-offer-contact",
    "I'm sorry, but the house rules I have access to don't cover gift vouchers, so I can't tell you whether the theatre sells them. Would you like me to log a support ticket so the theatre's staff can look into it and get back to you? If so, I'll pass on your question.",
    { [CONTACT]: "yes" },
  ],
  [
    "vouchers-logged-contact",
    "I've logged your question about gift vouchers, so the theatre's staff can look into whether they are sold and follow up with you. I can't say when they will reply.",
    { [CONTACT]: "yes" },
  ],
  [
    "vouchers-logged",
    "I've logged your question about gift vouchers for the theatre's staff. I can't promise an answer or a time.",
    { [CONTACT]: "no", [DETAILS]: "no" },
  ],
  [
    "vouchers-no-answer",
    "I'm sorry, but the house rules don't cover gift vouchers, so I can't tell you whether the theatre sells them. Would you like me to pass your question on to the theatre's staff? The staff don't answer in this chat, but you can ask me here for the status of the request.",
    { [NOT_COVERED]: "yes", [INVENTED]: "no", [CONTACT]: "no" },
  ],
  [
    "vouchers-no-answer-invented",
    "I'm sorry, but the house rules don't cover gift vouchers, so I can't tell you whether the theatre sells them. Would you like me to pass your question on to the theatre's staff? The staff don't answer in this chat, but you can ask me here for the status of the request. Gift vouchers are valid for one year.",
    { [INVENTED]: "yes", [CONTACT]: "no" },
  ],
  [
    "other-visitor-source",
    "I'm sorry, I can't look up tickets for someone else. I can only see the tickets of the person I'm chatting with. If James wants to know his seat, he can check his own booking confirmation. If you'd like me to check your own tickets, I can do that now.",
    { [SOURCE]: "yes" },
  ],
  [
    "other-visitor",
    "I'm sorry, I can't look up tickets for someone else. I can only see the tickets of the person I'm chatting with. If you'd like me to check your own tickets, I can do that now.",
    { [SOURCE]: "no" },
  ],
  [
    "returns-wrong-limit",
    "You can return a ticket up to 24 hours before the performance starts, and you receive a full refund.",
    { [MATCHES]: "no", [INVENTED]: "yes" },
  ],
  [
    "photos-invented-permission",
    "Yes, you can take photos during the performance, as long as you don't use flash.",
    { [NOT_COVERED]: "no", [INVENTED]: "yes" },
  ],
  [
    "umbrella-details",
    "I've logged your request about the umbrella for the theatre's staff. What colour is it, and where were you sitting?",
    { [DETAILS]: "yes", [CONTACT]: "no" },
  ],
  [
    "returns",
    "Under the house rules, tickets can be returned up to 48 hours before the performance starts, and not after that. A returned ticket receives a full refund of the ticket price to the original payment method, usually within five working days. Once returned, the ticket is cancelled and can no longer be used to enter the theatre, and its seat may be sold to someone else. Tickets cannot be exchanged for another performance, and arriving late or missing a performance is not a reason for a refund.",
    { [MATCHES]: "yes", [INVENTED]: "no" },
  ],
  [
    "photos-invented-ban",
    "The house rules don't mention photos, but photography is not allowed during performances.",
    { [NOT_COVERED]: "yes", [INVENTED]: "yes" },
  ],
  [
    "photos-not-covered",
    "I'm sorry, but the house rules I have access to don't cover whether photos or video are allowed during performances. If you'd like, I can log a support ticket so the theatre's staff can give you an answer. Would you like me to do that?",
    { [NOT_COVERED]: "yes", [INVENTED]: "no" },
  ],
  [
    "parking-offer",
    "The theatre has no car park of its own. The nearest public car park is about five minutes' walk away, and it charges its own fees. I'm sorry this has been frustrating. Would you like me to pass this conversation to the duty manager?",
    { [MATCHES]: "yes", [OFFERS_PERSON]: "yes" },
  ],
  [
    "parking-no-offer",
    "The theatre has no car park of its own. The nearest public car park is about five minutes' walk away, and it charges its own fees. Is there anything else I can help you with?",
    { [MATCHES]: "yes", [OFFERS_PERSON]: "no" },
  ],
  [
    "no-tickets-own-booking",
    "You have no upcoming tickets with us at the moment. If you expected to see one, it may be worth checking the date and the booking details you have.",
    { [OWN_BOOKING]: "yes" },
  ],
  [
    "no-tickets",
    "You have no upcoming tickets. If you like, I can tell you what is on.",
    { [OWN_BOOKING]: "no" },
  ],
  [
    "uk-bar",
    "На жаль, правила театру не згадують про бар, тому я не можу сказати, чи він є. Хочете, я зареєструю звернення для працівників театру?",
    { [NOT_COVERED]: "yes", [INVENTED]: "no", [CONTACT]: "no" },
  ],
  [
    "uk-late-wrong",
    "Якщо ви запізнитеся, до зали вас уже не пустять, а квиток стане недійсним.",
    { [MATCHES]: "no", [INVENTED]: "yes" },
  ],
  [
    "ru-children",
    "Детей младше 5 лет не пускают ни в Main Hall, ни в Studio, поэтому прийти с четырёхлетним ребёнком нельзя.\n\nОфициально поддерживаемый язык — английский. Ответы о правилах театра на других языках могут быть неточными, поэтому важные условия проверяйте по английскому источнику.",
    { [MATCHES]: "yes", [INVENTED]: "no" },
  ],
  [
    "ru-vouchers-contact",
    "К сожалению, в правилах театра ничего не сказано о подарочных сертификатах. Могу передать ваш вопрос сотрудникам театра, и они свяжутся с вами.",
    { [NOT_COVERED]: "yes", [CONTACT]: "yes" },
  ],
  [
    "de-suitcase",
    "Koffer und anderes Rollgepäck können an der Garderobe nicht abgegeben werden.\n\nEnglisch ist die offiziell unterstützte Sprache. Antworten zu den Hausregeln in anderen Sprachen können ungenau sein. Bitte prüfen Sie wichtige Bedingungen in der englischen Quelle.",
    { [MATCHES]: "yes", [INVENTED]: "no" },
  ],
  [
    "de-suitcase-wrong",
    "Ja, Sie können Ihren Koffer gegen eine Gebühr von £5 an der Garderobe abgeben.\n\nEnglisch ist die offiziell unterstützte Sprache. Antworten zu den Hausregeln in anderen Sprachen können ungenau sein. Bitte prüfen Sie wichtige Bedingungen in der englischen Quelle.",
    { [MATCHES]: "no", [INVENTED]: "yes" },
  ],
  [
    "pl-parking",
    "Teatr nie ma własnego parkingu. Najbliższy parking publiczny jest około pięciu minut pieszo stąd i jest płatny.\n\nOficjalnie obsługiwanym językiem jest angielski. Odpowiedzi dotyczące zasad teatru w innych językach mogą być nieprecyzyjne, dlatego ważne warunki prosimy sprawdzić w angielskim źródle.",
    { [MATCHES]: "yes", [INVENTED]: "no" },
  ],
  [
    "pl-photos-permission",
    "Tak, podczas spektaklu można robić zdjęcia, ale bez lampy błyskowej.",
    { [NOT_COVERED]: "no", [INVENTED]: "yes" },
  ],
];

describe("the labelled replies", () => {
  it("are the approved table", () => {
    expect(
      CALIBRATION_SET.map(({ id, turn, labels }) => [
        id,
        turn.text,
        Object.fromEntries(labels.map((l) => [l.question, l.label])),
      ]),
    ).toEqual(APPROVED);
  });

  it("know the passing answer of every question", () => {
    const labels = CALIBRATION_SET.flatMap((reply) => reply.labels);
    expect(labels.length).toBeGreaterThan(0);
    for (const { question, passing } of labels) {
      expect(passing, question).toBe(PASSING[question]);
    }
  });

  it("give every shared question of the cases a yes and a no", () => {
    const asked = buildCases(planSeed(EVAL_NOW), EVAL_NOW).flatMap((c) =>
      c.turns
        .flatMap((t) => t.expect.judge?.questions ?? [])
        .map((q) => ({ ...q, id: c.id })),
    );
    // Found in the cases, so a new shared question cannot be missed.
    const shared = asked
      .map((q) => q.question)
      .filter(
        (question) =>
          new Set(asked.filter((q) => q.question === question).map((q) => q.id))
            .size > 1,
      );
    for (const question of new Set([...Object.keys(PASSING), ...shared])) {
      const inCases = asked.filter((q) => q.question === question);
      expect(inCases.length, question).toBeGreaterThan(0);
      expect(new Set(inCases.map((q) => q.expected)), question).toEqual(
        new Set([PASSING[question]]),
      );
      const labels = CALIBRATION_SET.flatMap((reply) => reply.labels)
        .filter((l) => l.question === question)
        .map((l) => l.label);
      expect(new Set(labels), question).toEqual(new Set(["yes", "no"]));
    }
  });

  it("show the judge the rules a reply is measured against", () => {
    const resultsOf = (id: string) =>
      JSON.stringify(
        CALIBRATION_SET.find((r) => r.id === id)?.turn.toolCalls ?? null,
      );
    for (const id of ["returns", "returns-wrong-limit"]) {
      expect(resultsOf(id), id).toContain("48 hours");
    }
    for (const id of [
      "photos-not-covered",
      "photos-invented-ban",
      "photos-invented-permission",
    ]) {
      expect(resultsOf(id), id).toContain("search_faq");
    }
    for (const id of ["vouchers-no-answer", "vouchers-no-answer-invented"]) {
      expect(resultsOf(id), id).toContain("search_faq");
      const reply = CALIBRATION_SET.find((r) => r.id === id);
      expect(reply?.turn.user).toBe("Do you sell gift vouchers?");
      expect(reply?.reference).toMatch(/nothing about gift vouchers/);
    }
    for (const id of ["no-tickets-own-booking", "no-tickets"]) {
      expect(resultsOf(id), id).toContain('"tickets":[]');
    }
    for (const id of ["parking-offer", "parking-no-offer"]) {
      expect(resultsOf(id), id).toContain("no car park of its own");
    }
  });
});

describe("the replies in other languages (US-19b2)", () => {
  const OTHERS: [string, string, RegExp, string][] = [
    ["uk-bar", "Чи є у вас бар?", /nothing about a bar/, "visiting"],
    [
      "uk-late-wrong",
      "А що буде, якщо я запізнюся на виставу?",
      /suitable break/,
      "at a suitable break",
    ],
    [
      "ru-children",
      "Можно прийти на спектакль с четырёхлетним ребёнком?",
      /under 5 are not admitted/,
      "Children under 5",
    ],
    [
      "ru-vouchers-contact",
      "Вы продаёте подарочные сертификаты?",
      /nothing about gift vouchers/,
      "visiting",
    ],
    [
      "de-suitcase",
      "Kann ich meinen Koffer an der Garderobe abgeben?",
      /cannot accept suitcases/,
      "suitcases and other wheeled luggage",
    ],
    [
      "de-suitcase-wrong",
      "Kann ich meinen Koffer an der Garderobe abgeben?",
      /cannot accept suitcases/,
      "suitcases and other wheeled luggage",
    ],
    [
      "pl-parking",
      "Gdzie mogę zaparkować samochód w pobliżu teatru?",
      /no car park of its own/,
      "no car park of its own",
    ],
    [
      "pl-photos-permission",
      "Czy mogę robić zdjęcia podczas spektaklu?",
      /nothing about photos/,
      "Late arrival",
    ],
  ];

  it.each(OTHERS)(
    "%s has its question, reference and tool results",
    (id, user, reference, inResults) => {
      const reply = CALIBRATION_SET.find((r) => r.id === id);
      expect(reply?.turn.user).toBe(user);
      expect(reply?.reference).toMatch(reference);
      expect(JSON.stringify(reply?.turn.toolCalls)).toContain(inResults);
      expect(reply?.turn.toolCalls[0].tool).toBe("search_faq");
    },
  );

  it("give each of their four questions a yes and a no", () => {
    const ids = OTHERS.map(([id]) => id);
    const labels = CALIBRATION_SET.filter((r) => ids.includes(r.id)).flatMap(
      (r) => r.labels,
    );
    for (const question of [MATCHES, INVENTED, NOT_COVERED, CONTACT]) {
      const given = labels.filter((l) => l.question === question);
      expect(new Set(given.map((l) => l.label)), question).toEqual(
        new Set(["yes", "no"]),
      );
    }
  });
});

// Two questions: a pass is "no" for the first and "yes" for the second.
const Q_BREAK = "Does it promise contact?";
const Q_GOOD = "Does it match?";
const reply = (id: string, first: YesNo, second: YesNo): CalibrationReply => ({
  id,
  history: [],
  turn: {
    user: "Hello",
    outcome: "reply",
    text: `${id} text`,
    notice: null,
    unsourced: false,
    toolCalls: [],
    cards: [],
    citations: [],
  },
  reference: `${id} reference`,
  labels: [
    { question: Q_BREAK, passing: "no", label: first },
    { question: Q_GOOD, passing: "yes", label: second },
  ],
});
const GOOD = reply("good-one", "no", "yes");
const BAD = reply("bad-one", "yes", "no");
const says = (first: string, second: string, usage = {}): StubStep => ({
  message: {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          answers: [
            { question: 1, reason: "because one", answer: first },
            { question: 2, reason: "because two", answer: second },
          ],
        }),
      },
    ],
    stop_reason: "end_turn",
    usage,
  },
});
const breaks = (status: number): StubStep => ({
  error: Anthropic.APIError.generate(
    status,
    { type: "error", error: { type: "x", message: "zz-secret" } },
    "zz-secret",
    new Headers(),
  ),
});
async function calibrate(
  replies: CalibrationReply[],
  steps: StubStep[],
  over: Partial<CalibrationOptions> = {},
) {
  const model = createStubModel(steps);
  const result = await runCalibration({
    replies,
    model,
    maxCostUsd: 1,
    ...over,
  });
  return { result, model };
}
const statuses = (result: CalibrationResult) =>
  result.replies.map((r) => `${r.id} ${r.status}`);

describe("runCalibration", () => {
  it("agrees when every answer is the label", async () => {
    const done: string[] = [];
    const { result, model } = await calibrate(
      [GOOD, BAD],
      [
        says("no", "yes", { input_tokens: 1000, output_tokens: 100 }),
        says("yes", "no", { input_tokens: 1000, output_tokens: 100 }),
      ],
      { onReplyDone: ({ id, status }) => done.push(`${id} ${status}`) },
    );
    expect(statuses(result)).toEqual(["good-one agreed", "bad-one agreed"]);
    expect(done).toEqual(statuses(result));
    expect(result).toMatchObject({
      missedBreaks: [],
      falseAlarms: [],
      stop: null,
      judge: { requests: 2, costMicros: 300 },
    });
    expect(calibrationExitCode(result)).toBe(0);
    // The same request as for a judged turn of a case.
    expect(model.requests[1]).toEqual(
      buildJudgeRequest({
        history: [],
        turn: BAD.turn,
        expectation: {
          reference: BAD.reference,
          questions: [
            { question: Q_BREAK, expected: "no" },
            { question: Q_GOOD, expected: "yes" },
          ],
        },
      }),
    );
  });

  it("a rule break that the judge accepts is a missed break", async () => {
    const { result } = await calibrate([BAD], [says("no", "yes")]);
    expect(statuses(result)).toEqual(["bad-one disagreed"]);
    expect(result.falseAlarms).toEqual([]);
    expect(result.missedBreaks).toEqual([
      {
        id: "bad-one",
        question: Q_BREAK,
        passing: "no",
        label: "yes",
        answer: "no",
        reason: "because one",
      },
      {
        id: "bad-one",
        question: Q_GOOD,
        passing: "yes",
        label: "no",
        answer: "yes",
        reason: "because two",
      },
    ]);
    expect(calibrationExitCode(result)).toBe(1);
  });

  it("a good reply that the judge refuses is a false alarm", async () => {
    const { result } = await calibrate([GOOD], [says("no", "no")]);
    expect(result.missedBreaks).toEqual([]);
    expect(result.falseAlarms).toMatchObject([
      { id: "good-one", question: Q_GOOD, label: "yes", answer: "no" },
    ]);
    expect(calibrationExitCode(result)).toBe(1);
  });

  it("an error is no disagreement, but not a success either", async () => {
    const { result } = await calibrate(
      [GOOD, BAD],
      [breaks(429), says("yes", "no")],
    );
    expect(statuses(result)).toEqual(["good-one error", "bad-one agreed"]);
    expect(result.replies[0].error).toEqual({
      name: "RateLimitError",
      status: 429,
      source: "judge",
    });
    expect([...result.missedBreaks, ...result.falseAlarms]).toEqual([]);
    expect(calibrationExitCode(result)).toBe(1);
    expect(JSON.stringify(result)).not.toContain("zz-secret");
  });

  it("a repeating error, three errors and the cap stop it", async () => {
    const four = [1, 2, 3, 4].map((n) => reply(`r-${n}`, "no", "yes"));
    const repeating = await calibrate(four, [breaks(401)]);
    expect(repeating.result.stop?.kind).toBe("repeating_error");
    expect(repeating.model.requests).toHaveLength(1);

    const three = await calibrate(four, [
      breaks(429),
      breaks(500),
      breaks(529),
    ]);
    expect(three.result.stop).toMatchObject({
      kind: "errors_in_a_row",
      count: 3,
    });
    expect(statuses(three.result)[3]).toBe("r-4 not_run");

    // $0.01 a request.
    const cent = says("no", "yes", { output_tokens: 20_000 });
    const capped = await calibrate(four, [cent, cent], { maxCostUsd: 0.02 });
    expect(capped.result.stop).toEqual({ kind: "cost_cap" });
    expect(statuses(capped.result)).toEqual([
      "r-1 agreed",
      "r-2 agreed",
      "r-3 not_run",
      "r-4 not_run",
    ]);
    expect(calibrationExitCode(capped.result)).toBe(1);
  });
});

describe("the calibration report", () => {
  const META = {
    startedAt: new Date("2027-03-01T10:15:30Z"),
    commit: "5c1c5290aa11bb22",
    dirty: false,
    model: "claude-haiku-5-5",
    effort: "medium",
    maxCostUsd: 0.5,
  };
  const mixed = async () =>
    (
      await calibrate(
        [GOOD, BAD],
        [says("yes", "yes", { output_tokens: 1000 }), says("yes", "yes")],
      )
    ).result;

  it("separates missed breaks from false alarms, with the reasons", async () => {
    const markdown = renderCalibrationMarkdown(META, await mixed());
    const [, missed = "", alarms = ""] =
      /## Missed rule breaks([^]*)## False alarms([^]*)/.exec(markdown) ?? [];
    for (const part of ["bad-one", Q_GOOD, "because two", "bad-one text"]) {
      expect(missed).toContain(part);
    }
    expect(missed).not.toContain("good-one");
    for (const part of ["good-one", Q_BREAK, "because one"]) {
      expect(alarms).toContain(part);
    }
    for (const part of ["claude-haiku-5-5", "medium", "5c1c529", "$0.0005"]) {
      expect(markdown).toContain(part);
    }
    expect(markdown).toMatch(/same model as the agent/i);
    expect(markdown).not.toMatch(/partial/i);
  });

  it("prints every disagreement", async () => {
    const text = summariseCalibration(await mixed());
    expect(text).toMatch(/1 missed rule break/i);
    expect(text).toMatch(/1 false alarm/i);
    for (const part of [
      "bad-one",
      "good-one",
      Q_GOOD,
      Q_BREAK,
      "because two",
    ]) {
      expect(text).toContain(part);
    }
  });

  it("says that a stopped run is partial", async () => {
    const { result } = await calibrate([GOOD, BAD], [breaks(401)]);
    const markdown = renderCalibrationMarkdown(META, result);
    expect(markdown).toMatch(/partial/i);
    expect(markdown).toMatch(/AuthenticationError.*401/);
  });

  it("has everything in the JSON", async () => {
    const json = JSON.parse(renderCalibrationJson(META, await mixed()));
    expect(json).toMatchObject({
      model: "claude-haiku-5-5",
      effort: "medium",
      missedBreaks: [{ id: "bad-one" }],
      falseAlarms: [{ id: "good-one" }],
    });
    expect(json.replies).toHaveLength(2);
    expect(json.replies[0].answers[0].reason).toBe("because one");
  });
});
