// The login screen (SPEC §3.2, §9.2; DESIGN.md §5.12): each guest is a
// ticket stub, who they are above the tear line and what they hold below
// it. Everything on a stub comes from typed server data (src/server/
// personas.ts); the signed-in state comes from the sessions read by the
// page. "Try the full flow" (US-18) is text only: no button, no link.

import type { OperatorCard, PersonaCard } from "@/server/personas";
import { GuestActions } from "./guest-actions";
import { SUGGESTED_QUESTIONS } from "./suggested-questions";

interface LoginScreenProps {
  personas: PersonaCard[];
  operator: OperatorCard | null;
  signedInPersona: string | null;
  operatorSignedIn: boolean;
}

// The steps of "Try the full flow" (SPEC Decision log "Full flow block").
const FULL_FLOW_STEPS: readonly string[] = [
  "Sign in as any guest and send the complaint from “Things to ask”.",
  "The assistant passes it to the duty manager. Press “Open operator panel” under its notice and reply.",
  "Go back to the chat: your reply appears there.",
];

const sectionHeading = "font-sans text-label text-paper-muted uppercase";

function Monogram({ initials }: { initials: string }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-15 shrink-0 place-items-center rounded-full border border-gold bg-crimson-deep font-display text-heading text-gold"
    >
      {initials}
    </span>
  );
}

// The role line, or the "Signed in" marker in its place (same line height,
// so the stub keeps its height).
function RoleLine({ role, signedIn }: { role: string; signedIn: boolean }) {
  if (!signedIn) {
    return <p className="text-small text-paper-muted">{role}</p>;
  }
  return (
    <p className="text-small text-paper">
      <span
        aria-hidden="true"
        className="mr-2 inline-block size-1.75 rounded-full bg-gold align-middle"
      />
      <span className="text-label uppercase">Signed in</span>
    </p>
  );
}

function StubTop({
  name,
  initials,
  role,
  signedIn,
}: {
  name: string;
  initials: string;
  role: string;
  signedIn: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3.5 px-4.5 pt-4.5 pb-3.5">
      <Monogram initials={initials} />
      <div className="min-w-0">
        <h3 className="wrap-break-word">{name}</h3>
        <RoleLine role={role} signedIn={signedIn} />
      </div>
    </div>
  );
}

const stubBottom = "flex min-w-0 flex-col gap-2.5 px-4.5 pt-3.5 pb-4";

function PersonaStubCard({
  card,
  signedIn,
}: {
  card: PersonaCard;
  signedIn: boolean;
}) {
  const { stub } = card;
  return (
    <li
      className={`guest surface ${signedIn ? "outline outline-offset-4 outline-gold" : ""}`}
    >
      <StubTop
        name={card.displayName}
        initials={card.initials}
        role="Customer"
        signedIn={signedIn}
      />
      <div aria-hidden="true" className="holes tear" />
      <div className={stubBottom}>
        <p className="flex items-baseline gap-2.5">
          <span className="font-display text-numeral-sm text-gold">
            {stub.count}
          </span>{" "}
          <span className="text-label text-paper-muted uppercase">
            {stub.countLabel}
          </span>
        </p>
        {stub.show ? (
          <div className="wrap-break-word">
            <p className="font-display text-heading">{stub.show.title}</p>
            <p className="text-small text-paper">
              {stub.show.hallName} · {stub.show.when}
            </p>
          </div>
        ) : (
          <p className="text-small text-paper-muted">No upcoming shows.</p>
        )}
        {stub.extraLines.map((line) => (
          <p key={line} className="text-small text-paper">
            {line}
          </p>
        ))}
        <GuestActions
          role="customer"
          persona={card.personaKey}
          name={card.displayName}
          signedIn={signedIn}
        />
      </div>
    </li>
  );
}

function OperatorStubCard({
  operator,
  signedIn,
}: {
  operator: OperatorCard;
  signedIn: boolean;
}) {
  return (
    <li
      className={`guest border border-paper-muted ${signedIn ? "outline outline-offset-4 outline-gold" : ""}`}
    >
      <StubTop
        name={operator.displayName}
        initials={operator.initials}
        role="Duty manager"
        signedIn={signedIn}
      />
      {/* A plain rule: perforation on the dark page reads wrong. */}
      <div
        aria-hidden="true"
        className="self-center border-t border-paper-muted"
      />
      <div className={stubBottom}>
        <p className="text-label text-paper-muted uppercase">Staff</p>
        <p className="text-small text-paper">
          Answers the conversations the assistant hands over.
        </p>
        <GuestActions role="operator" signedIn={signedIn} />
      </div>
    </li>
  );
}

export function LoginScreen({
  personas,
  operator,
  signedInPersona,
  operatorSignedIn,
}: LoginScreenProps) {
  return (
    <main className="login">
      <div className="login-body">
        <p className="font-script text-script text-gold">Good evening</p>
        <h1>The Candlewick Theatre</h1>
        <p className="text-paper-muted">
          Ask our box office assistant about the playbill, your tickets or house
          rules. Choose a guest to begin; there is no password.
        </p>
        <p className="border-l border-paper-muted pl-3 text-small text-paper">
          All data is fictional. Do not enter personal information.
        </p>

        <section aria-labelledby="guests-heading">
          <h2 id="guests-heading" className={`mb-3 ${sectionHeading}`}>
            Choose a guest
          </h2>
          <ul className="guests">
            {personas.map((card) => (
              <PersonaStubCard
                key={card.personaKey}
                card={card}
                signedIn={card.personaKey === signedInPersona}
              />
            ))}
            {operator && (
              <OperatorStubCard
                operator={operator}
                signedIn={operatorSignedIn}
              />
            )}
          </ul>
        </section>

        <div className="login-more">
          <section aria-labelledby="ask-heading">
            <h2 id="ask-heading" className={`mb-3 ${sectionHeading}`}>
              Things to ask
            </h2>
            <ul className="grid gap-2">
              {SUGGESTED_QUESTIONS.map((question) => (
                <li
                  key={question}
                  className="quote font-display text-body text-paper"
                >
                  {question}
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="flow-heading">
            <h2 id="flow-heading" className={`mb-3 ${sectionHeading}`}>
              Try the full flow
            </h2>
            {/* role="list": Safari drops the role of a list with no markers. */}
            <ol role="list" className="grid gap-3">
              {FULL_FLOW_STEPS.map((step, index) => (
                <li key={step} className="flex items-baseline gap-2">
                  <span className="w-4 shrink-0 text-paper-muted lining-nums tabular-nums">
                    {index + 1}.
                  </span>{" "}
                  <span className="min-w-0 text-paper">{step}</span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </div>
    </main>
  );
}
