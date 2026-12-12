import { getDb } from "@/db/client";
import { loadOperatorCard, loadPersonaCards } from "@/server/personas";
import { getSession } from "@/server/session";
import { LoginScreen } from "@/ui/login-screen";

// Login screen (SPEC §3.2, §9.2; DESIGN.md §5.12). One `now` for every
// stub, so relative dates agree.
export default async function Home() {
  const now = new Date();
  const db = getDb();
  const [customer, operator, personas, operatorCard] = await Promise.all([
    getSession("customer"),
    getSession("operator"),
    loadPersonaCards(db, now),
    loadOperatorCard(db),
  ]);

  return (
    <LoginScreen
      personas={personas}
      operator={operatorCard}
      signedInPersona={customer?.personaKey ?? null}
      operatorSignedIn={operator !== null}
    />
  );
}
