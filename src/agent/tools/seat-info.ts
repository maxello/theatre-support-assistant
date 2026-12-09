// get_seat_info (SPEC §6.1, §6.2; US-8a; Decision log "Seat details"): the
// static facts of one seat: its view, price zone, price and wheelchair
// access. Read only. No event, no availability, no ticket or holder data,
// and no card: the model gets the facts as labels. Data access is injected
// (`SeatInfoData`, implemented in src/server/seats.ts, which the seat route
// shares), so the core never imports Prisma queries directly.

import { z } from "zod";
import { HALL_KEYS, type HallKey, type SeatSection } from "@/db/seed/halls";
import { priceLabel, zoneLabel } from "./labels";
import { lowercase } from "./playbill";
import { defineTool, ToolResultError, type AnyAgentTool } from "./registry";

export const SEAT_NOT_FOUND =
  "No seat was found at this position in this hall.";

export const SEAT_SECTIONS = ["studio", "stalls", "balcony"] as const;

// Row and seat numbers start at 1; the upper bound keeps them inside a
// Postgres int (plan D5). Zod only: strict tool use drops numeric bounds.
const SeatNumber = z.number().int().positive().max(9999);

// Strict tool use does not guarantee enum casing: lowercase strings first.
export const GetSeatInfoInput = z.strictObject({
  hall: z.preprocess(lowercase, z.enum(HALL_KEYS)),
  section: z.preprocess(lowercase, z.enum(SEAT_SECTIONS)),
  row: SeatNumber,
  seat: SeatNumber,
});

// What the model gets and tool_calls stores (plan D3): labels, no pence,
// no hall key, no ids.
export const GetSeatInfoOutput = z.strictObject({
  hallName: z.string().min(1),
  section: z.enum(SEAT_SECTIONS),
  row: z.number().int().positive(),
  seat: z.number().int().positive(),
  zoneLabel: z.string().min(1).nullable(),
  priceLabel: z.string().min(1),
  wheelchairSpace: z.boolean(),
  view: z.string().nullable(),
});

// A seat's facts as the data layer returns them (src/server/seats.ts).
export interface SeatFactsRow {
  hall: { key: string; name: string };
  section: SeatSection;
  row: number;
  number: number;
  priceZone: string;
  pricePence: number;
  isWheelchair: boolean;
  viewDescription: string | null;
}

export interface SeatInfoData {
  // The seat at this position in this hall, or null (a section of the other
  // hall included).
  findSeat(args: {
    hallKey: HallKey;
    section: SeatSection;
    row: number;
    number: number;
  }): Promise<SeatFactsRow | null>;
}

// What, when, when not and formats (SPEC §6.2). No dates: part of the
// cached prefix.
const GET_SEAT_INFO_DESCRIPTION = `Gives the facts of one seat: the hall, its price zone, its ticket price as a label, whether it is a wheelchair space, and a description of the view from it (the view can be missing). Prices are fixed per zone, the same for every performance. Use it when the visitor asks about a specific seat's view, price, zone or wheelchair access. The zone and view of the visitor's own seats come from get_my_tickets; use this tool for any other seat, or for wheelchair access of the visitor's own seat (its hall, section, row and seat are in get_my_tickets). Parameters: hall is small or large (small is the Studio, large is the Main Hall); section is studio (the Studio's only section), stalls or balcony (the Main Hall); row and seat are whole numbers from 1, as on the ticket. Do not use it to find out whether a seat is free or sold: it cannot say. For how many seats are left at a performance use get_availability. A seat that does not exist in that hall is reported as not found.`;

export function createSeatInfoTools(data: SeatInfoData): AnyAgentTool[] {
  return [
    defineTool({
      name: "get_seat_info",
      description: GET_SEAT_INFO_DESCRIPTION,
      input: GetSeatInfoInput,
      output: GetSeatInfoOutput,
      async run(input) {
        const facts = await data.findSeat({
          hallKey: input.hall,
          section: input.section,
          row: input.row,
          number: input.seat,
        });
        // Every unknown position looks the same (plan D6).
        if (!facts) throw new ToolResultError(SEAT_NOT_FOUND);
        return {
          hallName: facts.hall.name,
          section: facts.section,
          row: facts.row,
          seat: facts.number,
          zoneLabel: zoneLabel(facts.priceZone),
          priceLabel: priceLabel(facts.pricePence),
          wheelchairSpace: facts.isWheelchair,
          view: facts.viewDescription,
        };
      },
    }),
  ];
}
