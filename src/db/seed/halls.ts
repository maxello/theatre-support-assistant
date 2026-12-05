// Seed halls and their seats (SPEC §4 "Halls and seat layout"). Seat
// coordinates are computed here from a parametric definition and stored in
// the database; the seat map (US-8) renders them with halls.layout.
//
// Geometry: every row is an arc around the hall's focal point (the stage).
// Positions along a row are arc lengths from the hall's centre line, so seat
// pitch and aisle widths are the same in every row. Seats are numbered left
// to right as drawn (increasing x); row and seat numbers restart per section.
// `angle` is the rotation in degrees that turns a seat drawn facing up (-y)
// towards the focal point.

import { z } from "zod";

// Hall keys, shared with the agent tools (US-6a).
export const HALL_KEYS = ["small", "large"] as const;
export type HallKey = (typeof HALL_KEYS)[number];
export type SeatSection = "studio" | "stalls" | "balcony";

const Point = z.tuple([z.number(), z.number()]);

// Contract of halls.layout (jsonb). US-8 parses it with this schema.
export const HallLayout = z.object({
  viewBox: z.object({
    x: z.number(),
    y: z.number(),
    width: z.number().positive(),
    height: z.number().positive(),
  }),
  stage: z.object({ points: z.array(Point).min(3) }),
  sections: z
    .array(
      z.object({
        section: z.enum(["studio", "stalls", "balcony"]),
        label: z.string().min(1),
        x: z.number(),
        y: z.number(),
      }),
    )
    .min(1),
  aisles: z.array(z.object({ points: z.array(Point).min(2) })),
});
export type HallLayoutData = z.infer<typeof HallLayout>;

export interface PlanSeat {
  section: SeatSection;
  row: number;
  number: number;
  // Geometry only (not stored): seats in one block have no aisle between them.
  block: number;
  x: number;
  y: number;
  angle: number;
  priceZone: string;
  // GBP, integer pence.
  price: number;
  viewDescription: string;
  isWheelchair: boolean;
}

export interface PlanHall {
  key: HallKey;
  name: string;
  layout: HallLayoutData;
  seats: PlanSeat[];
}

// Price zones follow section and row (SPEC §4); prices are fixed per zone.
const ZONES = {
  "studio-front": {
    price: 2800,
    view: "Front rows of the Studio, close to the thrust stage.",
  },
  "studio-rear": {
    price: 2200,
    view: "Raised rear rows of the Studio, looking down on the stage.",
  },
  "stalls-front": {
    price: 4500,
    view: "Front stalls, close to the stage.",
  },
  "stalls-rear": {
    price: 3500,
    view: "Rear stalls, with a full view of the stage.",
  },
  balcony: {
    price: 2000,
    view: "Balcony, above and behind the stalls, with a view of the whole stage.",
  },
} as const;
type ZoneKey = keyof typeof ZONES;

function zoneOf(section: SeatSection, row: number): ZoneKey {
  if (section === "studio") return row <= 2 ? "studio-front" : "studio-rear";
  if (section === "stalls") return row <= 3 ? "stalls-front" : "stalls-rear";
  return "balcony";
}

interface SectionDef {
  section: SeatSection;
  label: string;
  // Seats per block, left to right, for each row (row 1 first).
  rows: number[][];
  firstRadius: number;
  rowSpacing: number;
  // Arc length between seat centres in a block, and the width of an aisle.
  pitch: number;
  aisle: number;
  // Seat positions (row, number) that are wheelchair spaces.
  wheelchair?: [number, number][];
}

interface HallDef {
  key: HallKey;
  name: string;
  sections: SectionDef[];
  stage: [number, number][];
}

const MARGIN = 40;
const LABEL_GAP = 45;

const round = (value: number) => Math.round(value * 100) / 100 + 0;

// A point at arc length `s` from the centre line (positive = left) on a
// circle of radius `r` around the focal point (0, 0), below it.
function polar(r: number, s: number): [number, number] {
  const theta = Math.PI / 2 + s / r;
  return [r * Math.cos(theta), r * Math.sin(theta)];
}

// Arc positions of the seats in one row, left to right, with their block.
function rowPositions(blocks: number[], pitch: number, aisle: number) {
  const total =
    blocks.reduce((sum, n) => sum + n * pitch, 0) + (blocks.length - 1) * aisle;
  const positions: { s: number; block: number }[] = [];
  const aisleCentres: number[] = [];
  let edge = total / 2; // left edge, as an arc length from the centre line
  blocks.forEach((count, block) => {
    for (let i = 0; i < count; i++) {
      positions.push({ s: edge - pitch / 2 - i * pitch, block });
    }
    edge -= count * pitch;
    if (block < blocks.length - 1) {
      aisleCentres.push(edge - aisle / 2);
      edge -= aisle;
    }
  });
  return { positions, aisleCentres };
}

// Arc around the focal point, from -span to +span degrees off the centre line.
function stageArc(radius: number, span: number): [number, number][] {
  const points: [number, number][] = [];
  for (let deg = -span; deg <= span; deg += 10) {
    const theta = ((90 + deg) * Math.PI) / 180;
    points.push([radius * Math.cos(theta), radius * Math.sin(theta)]);
  }
  return points;
}

const HALL_DEFS: HallDef[] = [
  {
    key: "small",
    name: "Studio",
    // Thrust stage: it reaches into the rows from the back wall.
    stage: [
      [-60, -90],
      [60, -90],
      [60, 20],
      [35, 60],
      [-35, 60],
      [-60, 20],
    ],
    sections: [
      {
        section: "studio",
        label: "Studio",
        rows: [6, 8, 10, 10, 12, 14].map((n) => [Math.ceil(n / 2), n / 2]),
        firstRadius: 110,
        rowSpacing: 42,
        pitch: 36,
        aisle: 40,
      },
    ],
  },
  {
    key: "large",
    name: "Main Hall",
    // Proscenium stage with a curved apron, in front of the focal point.
    stage: stageArc(210, 60),
    sections: [
      {
        section: "stalls",
        label: "Stalls",
        rows: [
          [3, 6, 3],
          [3, 7, 3],
          [4, 6, 4],
          [4, 6, 4],
          [4, 7, 4],
          [5, 6, 5],
          [5, 6, 5],
        ],
        firstRadius: 260,
        rowSpacing: 40,
        pitch: 34,
        aisle: 44,
        wheelchair: [
          [7, 1],
          [7, 16],
        ],
      },
      {
        section: "balcony",
        label: "Balcony",
        rows: [
          [3, 4, 3],
          [3, 4, 3],
        ],
        firstRadius: 580,
        rowSpacing: 40,
        pitch: 34,
        aisle: 44,
      },
    ],
  },
];

function buildHall(def: HallDef): PlanHall {
  const seats: PlanSeat[] = [];
  const aisles: [number, number][][] = [];
  const labels: {
    section: SeatSection;
    label: string;
    at: [number, number];
  }[] = [];

  for (const section of def.sections) {
    const wheelchair = new Set(
      (section.wheelchair ?? []).map(([row, n]) => `${row}:${n}`),
    );
    const aislePoints: [number, number][][] = [];
    let lastRadius = section.firstRadius;

    section.rows.forEach((blocks, index) => {
      const row = index + 1;
      const r = section.firstRadius + index * section.rowSpacing;
      lastRadius = r;
      const { positions, aisleCentres } = rowPositions(
        blocks,
        section.pitch,
        section.aisle,
      );
      positions.forEach(({ s, block }, i) => {
        const number = i + 1;
        const [x, y] = polar(r, s);
        const thetaDeg = 90 + ((s / r) * 180) / Math.PI;
        const zone = zoneOf(section.section, row);
        seats.push({
          section: section.section,
          row,
          number,
          block,
          x,
          y,
          angle: thetaDeg - 90,
          priceZone: zone,
          price: ZONES[zone].price,
          viewDescription: ZONES[zone].view,
          isWheelchair: wheelchair.has(`${row}:${number}`),
        });
      });
      aisleCentres.forEach((s, a) => {
        (aislePoints[a] ??= []).push(polar(r, s));
      });
    });

    // Extend each aisle half a row beyond the first and last rows.
    for (const points of aislePoints) {
      const [first, last] = [points[0], points[points.length - 1]];
      const extend = (p: [number, number], factor: number) => {
        const len = Math.hypot(p[0], p[1]);
        const k = (len + factor * (section.rowSpacing / 2)) / len;
        return [p[0] * k, p[1] * k] as [number, number];
      };
      aisles.push([extend(first, -1), ...points, extend(last, 1)]);
    }
    labels.push({
      section: section.section,
      label: section.label,
      at: polar(lastRadius + LABEL_GAP, 0),
    });
  }

  // Translate so the viewBox starts at (0, 0) with a margin on every side.
  const all = [
    ...seats.map((s) => [s.x, s.y] as [number, number]),
    ...def.stage,
    ...aisles.flat(),
    ...labels.map((l) => l.at),
  ];
  const minX = Math.min(...all.map((p) => p[0])) - MARGIN;
  const minY = Math.min(...all.map((p) => p[1])) - MARGIN;
  const maxX = Math.max(...all.map((p) => p[0])) + MARGIN;
  const maxY = Math.max(...all.map((p) => p[1])) + MARGIN;
  const move = ([x, y]: [number, number]): [number, number] => [
    round(x - minX),
    round(y - minY),
  ];

  return {
    key: def.key,
    name: def.name,
    layout: {
      viewBox: {
        x: 0,
        y: 0,
        width: Math.ceil(maxX - minX),
        height: Math.ceil(maxY - minY),
      },
      stage: { points: def.stage.map(move) },
      sections: labels.map((l) => {
        const [x, y] = move(l.at);
        return { section: l.section, label: l.label, x, y };
      }),
      aisles: aisles.map((points) => ({ points: points.map(move) })),
    },
    seats: seats.map((seat) => {
      const [x, y] = move([seat.x, seat.y]);
      return { ...seat, x, y, angle: round(seat.angle) };
    }),
  };
}

// Both seed halls with their seats.
export function buildHalls(): PlanHall[] {
  return HALL_DEFS.map(buildHall);
}
