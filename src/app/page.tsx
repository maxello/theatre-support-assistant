import Link from "next/link";
import { getDb } from "@/db/client";
import { loadPersonaCards } from "@/server/personas";
import { getSession } from "@/server/session";
import { SignInButton } from "@/ui/sign-in-button";
import { SignOutButton } from "@/ui/sign-out-button";
import { SUGGESTED_QUESTIONS } from "@/ui/suggested-questions";

// Login screen (SPEC §3.2, §9.2). Unstyled until stage 1.5.
export default async function Home() {
  const [customer, operator, cards] = await Promise.all([
    getSession("customer"),
    getSession("operator"),
    loadPersonaCards(getDb(), new Date()),
  ]);

  return (
    <main>
      <h1>Theatre Support Assistant</h1>
      <p>All data is fictional. Do not enter personal information.</p>

      {(customer || operator) && (
        <section aria-labelledby="active-sessions-heading">
          <h2 id="active-sessions-heading">Active sessions</h2>
          <ul>
            {customer && (
              <li>
                <Link href="/chat">Continue as {customer.displayName}</Link>{" "}
                <SignOutButton role="customer" label="Sign out (customer)" />
              </li>
            )}
            {operator && (
              <li>
                <Link href="/operator">Open operator panel</Link>{" "}
                <SignOutButton role="operator" label="Sign out (operator)" />
              </li>
            )}
          </ul>
        </section>
      )}

      <section aria-labelledby="personas-heading">
        <h2 id="personas-heading">Personas</h2>
        <ul>
          {cards.map((card) => (
            <li key={card.personaKey}>
              <h3>{card.displayName}</h3>
              <p>{card.description}</p>
              <SignInButton
                persona={card.personaKey}
                label={`Sign in as ${card.displayName}`}
                redirectTo="/chat"
              />
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="operator-heading">
        <h2 id="operator-heading">Operator</h2>
        <SignInButton
          persona="operator"
          label="Sign in as operator"
          redirectTo="/operator"
        />
      </section>

      <section aria-labelledby="suggestions-heading">
        <h2 id="suggestions-heading">Suggested questions</h2>
        <ul>
          {SUGGESTED_QUESTIONS.map((question) => (
            <li key={question}>{question}</li>
          ))}
        </ul>
      </section>
    </main>
  );
}
