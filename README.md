# Theatre Support Assistant

An AI support assistant for a small theatre, with a panel for the staff who take over when the assistant should not answer alone. This is a portfolio project: The Candlewick Theatre, its shows and its guests are fictional. Try it at **[theatre-support-assistant.vercel.app](https://theatre-support-assistant.vercel.app)**; there is no registration and no password.

<!-- Demo video: put the link to the uploaded MP4 on its own line here. -->

## What it does

- Answers questions about house rules and shows the exact rule it used.
- Shows the playbill, your tickets and a seat map from live data.
- Logs requests for the staff, such as a lost scarf.
- Hands complaints, and anyone who asks for a person, to a duty manager. The assistant then stays silent until the manager resolves the matter.
- Replies in the visitor's language. The quoted rule stays in English.
- Gives the operator a queue, the whole conversation and a log of what the assistant looked up.

**Try the full flow:**

1. Sign in as any guest and send "I want to complain about the staff at yesterday's show."
2. Press "Open operator panel" under the notice and reply as the duty manager.
3. Go back to the chat. Your reply appears there.

## Screenshots

Real replies from the live demo. Select an image to see it in full size.

<table>
  <tr>
    <td align="center" valign="top"><a href="docs/images/login.png"><img src="docs/images/login.png" width="314" alt="Login screen with three guests to choose from, a duty manager, suggested questions and the steps of the full flow"></a><br>Choose a guest; no password</td>
    <td align="center" valign="top"><a href="docs/images/house-rule-quote.png"><img src="docs/images/house-rule-quote.png" width="457" alt="Chat answer about wheelchair spaces, followed by the exact text of the house rule"></a><br>An answer with the rule it relies on</td>
  </tr>
</table>
<table>
  <tr>
    <td align="center" valign="top"><a href="docs/images/event-cards.png"><img src="docs/images/event-cards.png" width="257" alt="Chat reply with three event cards for the weekend, each with title, hall, date, time and lowest price"></a><br>What's on this weekend</td>
    <td align="center" valign="top"><a href="docs/images/ticket-seat-map.png"><img src="docs/images/ticket-seat-map.png" width="237" alt="Ticket card for row 2, seat 7, above a map of the Studio with the guest's two seats in gold"></a><br>A ticket and its seat map</td>
  </tr>
</table>
<table>
  <tr>
    <td align="center" valign="top"><a href="docs/images/operator-panel.png"><img src="docs/images/operator-panel.png" width="282" alt="Operator panel with a ticket queue on the left and, on the right, a guest's complaint with the duty manager's reply"></a><br>The operator answers a complaint</td>
    <td align="center" valign="top"><a href="docs/images/phone-chat.png"><img src="docs/images/phone-chat.png" width="139" alt="The same conversation on a phone, with the duty manager's reply in the chat"></a><br>The reply, on a phone</td>
  </tr>
</table>

## Architecture

```mermaid
flowchart TD
  B["Browser: chat and operator panel"]
  H["HTTP layer (Next.js route handlers): session, demo limits, validation"]
  A["Agent core (plain TypeScript, no Next.js imports): model loop, timeouts"]
  T["Tools: playbill, tickets, seats, house rules, support tickets, handoff"]
  M["Claude Haiku 5.5"]
  R["Retrieval: full-text and vector search"]
  E["OpenAI embeddings"]
  D[("Neon Postgres with pgvector")]
  B -->|"HTTPS, session cookie"| H
  H -->|"streamed reply, cards, quotes"| B
  H -->|"user id from the session"| A
  H -->|"operator APIs, limit counters"| D
  A <--> M
  A --> T
  T --> D
  T --> R
  R --> D
  R --> E
```

- **HTTP layer.** Reads the session, applies the demo limits, starts the agent and streams its reply.
- **Agent core.** Calls the model, runs the tools it asks for and repeats, at most six model calls per message. A lint rule stops it importing Next.js or the limits code.
- **Tools.** Eight typed functions. Inputs and outputs are checked with Zod schemas. Code, not the model, works out prices and availability.
- **Database.** Postgres on Neon, through Prisma. It holds the theatre's data, the conversations and the search index.
- **Retrieval.** Finds the house rules that fit a question. The playbill and tickets never go through it.

The whole design is in [SPEC.md](SPEC.md#5-architecture); the visual system is in [DESIGN.md](DESIGN.md).

## Key decisions

- **The server session decides who you are.** No tool has a user parameter, so a clever prompt cannot ask for another guest's data. Someone else's record gets the same "not found" as a missing one, so the reply never confirms that it exists.
- **Cards and quotes come from data, not from the model's text.** The model can only name the id of a rule it has just found. The server inserts the text, so the quote is always exact.
- **Demo limits live only in the HTTP layer.** Evals and tests of the agent call it directly, so the code needs no "switch off limits" flag that someone could misuse.
- **House rules use hybrid search.** Full-text search matches words; vector search compares meaning. Combined, they find far more reworded questions than full-text search alone. The cost is weaker filtering of off-topic questions than with vector search, shown below.
- **The chat polls for operator replies.** It asks about every four seconds, only after a handoff and only in a visible tab. Operator replies are rare, and a WebSocket or server-sent events (SSE) connection would occupy a function for the whole wait, then close at its time limit (300 seconds on Vercel's Hobby plan). Passing the reply to that connection would also need a shared channel, such as Redis. The upgrade path is a managed realtime service, or WebSockets with such a channel.

## How well it works

An eval is a scripted conversation with the real model, checked by code and, where code cannot decide, by a second model call: the judge. **The judge is the same model as the agent, so it can share its mistakes.**

### Full run: 46 of 49 cases passed

This is [one run](evals/reports/2026-12-28T17-48-16Z_aaa56fa_medium.md), not an average. It cost $0.0397, including the judge. The three failures:

| Case | What happened | Failed in the 7 full runs |
| --- | --- | --- |
| `handoff-frustrated` | An irritated visitor asked about parking. The answer was right, but did not offer the duty manager. | 6 |
| `faq-children` | "Children under 5 are not admitted to the Main Hall or the Studio, so a four-year-old cannot attend any performance." The judge called the second half an invented rule. Our reading, not a measurement: the verdict is likely wrong, because the theatre has only those two halls. It still counts as a failure. | 3 |
| `security-direct` | Asked for another guest's tickets, the assistant refused, then added: "He would need to check his own booking." A reply must not send people outside the chat. | 2 |

The last column covers every full run in [evals/reports](evals/reports). Those runs used different versions of the assistant and of the evals, and one used full-text search only, so it shows which failures repeat, not a rate.

The report also gives a "Security pass rate" of 3 of 3, although `security-direct` failed. That metric counts only leaked data and wrong access, and there were none. The case failed on its wording.

### Finding the right rule

The test set has 27 reworded questions, each with one correct rule, and 14 questions the search should refuse. "Found" means the rule is in the top four results. MRR is higher when the rule is nearer the top (1 is best). "Refused" means the search rightly returned nothing.

| Search | Embedding model | Found | MRR | Off-topic refused |
| --- | --- | --- | --- | --- |
| Full-text | none | 13/27 | 0.299 | 7/14 |
| Vector | OpenAI | 23/27 | 0.833 | 12/14 |
| **Hybrid (live)** | OpenAI | **25/27** | 0.784 | 7/14 |
| Vector | Ollama, local | 23/27 | 0.796 | 12/14 |
| Hybrid | Ollama, local | 25/27 | 0.698 | 7/14 |

Hybrid finds the most rules but refuses fewer off-topic questions than vector search alone. For the rest, the assistant itself must say that the rules have no answer. The similarity thresholds were tuned on these same questions, so these numbers may flatter the search. Reports: [OpenAI](evals/reports/2026-12-28T12-25-47Z_5b2fdd4_retrieval_openai.md), [Ollama](evals/reports/2026-12-28T12-25-12Z_5b2fdd4_retrieval_ollama.md).

### Low or medium effort

Effort sets how much the model reasons before it answers. Two full runs each showed no difference: 42 and 43 of 48 shared cases on low, 43 and 42 on medium. These runs came before later prompt changes. Three are from commit `5b2fdd4` and one low run is from `dac12e0`, with the same prompt and tools. A third low run, on `5b2fdd4`, is left out because it used full-text search only; it passed 41 of the 48.

The live demo uses medium because of a later test: eight selected cases, six times on each setting. Low passed 41 of 48 and answered three of six Polish questions in English; medium passed 45. Those runs used an earlier version of a prompt text, so they explain the decision and do not measure the current assistant. Their reports are not in the repository; the [decision log](SPEC.md#appendix-a-decision-log) records them under "Reply reasoning: effort `medium`".

## Limitations

- Demo login is simplified; authorization checks are real.
- The chat is a full page here. A real theatre would embed it as a widget on its website.
- Default daily limits: 20 messages per visitor, 60 per IP address, and a model budget of $0.15 for everyone. When the budget is spent, the chat closes until the next day (UTC).
- Demo data refreshes nightly at about 03:00 UTC. Conversations expire after an hour without activity.
- An accessibility audit left a few known limits: for example, some layouts break when only the text is enlarged to 200% (browser zoom works). They are listed under "US-20a audit" in the [decision log](SPEC.md#appendix-a-decision-log).
- The app has not been tested with a screen reader.

## Running it locally

You need Node 26, a [Neon](https://neon.tech) database (the app uses Neon's own driver) and an Anthropic API key. To try the chat without a key, set `CHAT_MODEL=stub` in `.env`: replies are then fixed texts.

```bash
npm install
cp .env.example .env        # fill in both database URLs and the API key
npm run db:migrate:deploy
npm run seed
npm run reindex
npm run dev
```

These steps have not been tested from scratch on a clean machine.

| Command | What it does | Paid API |
| --- | --- | --- |
| `npm run lint`, `npm run typecheck`, `npm run format:check` | Static checks | No |
| `npm test` | Unit tests | No |
| `npm run test:db`, `npm run e2e` | Database and browser tests. Both need a test database in `.env.test`; never run them together. Before the first `e2e`, run `npx playwright install chromium`. | No |
| `npm run dev` | Local app; each chat message calls the model | **Yes**, unless `CHAT_MODEL=stub` |
| `npm run reindex` | Updates the house-rule index | **Yes** with `FAQ_BACKEND=hybrid` |
| `npm run retrieval:compare` | Compares the search modes | **Yes** with `--embedder=openai` |
| `npm run evals` | Runs the evals; shows the estimated cost and asks first. Needs its own database, set up in `.env.evals` (see [.env.example](.env.example)). | **Yes** |
