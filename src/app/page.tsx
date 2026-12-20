import { getDb } from "@/db/client";
import { loadOperatorCard, loadPersonaCards } from "@/server/personas";
import { getSession } from "@/server/session";
import { LoginScreen } from "@/ui/login-screen";

// Login screen (SPEC §3.2, §9.2; DESIGN.md §5.12). One `now` for every
// stub, so relative dates agree.
export default async function Home() {
  const now = new Date();
  const db = getDb();
  // The signed-in customer's card counts their own support tickets (US-15b).
  const customerSession = getSession("customer");
  const [customer, operator, personas, operatorCard] = await Promise.all([
    customerSession,
    getSession("operator"),
    customerSession.then((session) =>
      loadPersonaCards(
        db,
        now,
        session && { userId: session.userId, visitorId: session.visitorId },
      ),
    ),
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
