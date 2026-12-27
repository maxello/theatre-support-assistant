// The agent's tools over the database (SPEC §6.1): one list for the chat
// route (chat-handlers.ts) and the evals (US-19a), so both run the same
// agent. No `next/*`.

import { createFaqTools } from "@/agent/tools/faq";
import { createHandoffTools } from "@/agent/tools/handoff";
import { createMySupportTicketsTools } from "@/agent/tools/my-support-tickets";
import { createMyTicketsTools } from "@/agent/tools/my-tickets";
import { createPlaybillTools } from "@/agent/tools/playbill";
import type { AnyAgentTool } from "@/agent/tools/registry";
import { createSeatInfoTools } from "@/agent/tools/seat-info";
import { createSupportTicketTools } from "@/agent/tools/support-tickets";
import type { PrismaClient } from "@/generated/prisma/client";
import { createFaqData } from "./faq";
import { selectFaqBackend } from "./faq-backend";
import { createHandoffData } from "./handoffs";
import { createMyTicketsData } from "./my-tickets";
import { createPlaybillData } from "./playbill";
import { createSeatInfoData } from "./seats";
import {
  createMySupportTicketsData,
  createSupportTicketsData,
} from "./support-tickets";

export interface AgentToolsOptions {
  // Called when a hybrid FAQ search falls back to FTS.
  onFaqFallback?: () => void;
}

// Throws on a FAQ backend configuration error (US-14c).
export function createAgentTools(
  db: PrismaClient,
  env: Record<string, string | undefined>,
  { onFaqFallback }: AgentToolsOptions = {},
): AnyAgentTool[] {
  const faq = selectFaqBackend(env);
  return [
    ...createPlaybillTools(createPlaybillData(db)),
    ...createMyTicketsTools(createMyTicketsData(db)),
    ...createSeatInfoTools(createSeatInfoData(db)),
    ...createFaqTools(
      createFaqData(
        db,
        faq.backend === "hybrid" ? { ...faq, onFallback: onFaqFallback } : faq,
      ),
    ),
    ...createSupportTicketTools(createSupportTicketsData(db)),
    ...createMySupportTicketsTools(createMySupportTicketsData(db)),
    ...createHandoffTools(createHandoffData(db)),
  ];
}
