import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { QueueFilters, QueueRow } from "./operator-panel-state";
import { OperatorQueue, StatusTag } from "./operator-queue";

// US-17b AC4, AC10 (DESIGN.md §5.15 "Queue pane", "Status tag"; Decision
// log "US-17b plan answers" (2)): server markup of the queue pane.

const NOW = "2026-07-15T10:00:00.000Z";
const minutesAgo = (n: number) =>
  new Date(new Date(NOW).getTime() - n * 60_000).toISOString();

const row = (overrides: Partial<QueueRow>): QueueRow => ({
  id: "0193a6f0-0000-7000-8000-000000000001",
  type: "ticket",
  status: "open",
  category: "other",
  subject: "A subject",
  customerName: "Box Office Customer",
  operatorName: null,
  createdAt: minutesAgo(5),
  ...overrides,
});

const QUEUE: QueueRow[] = [
  row({
    id: "0193a6f0-0000-7000-8000-000000000001",
    type: "handoff",
    category: "other",
    subject: "I'd like to talk to a person",
    customerName: "Emma Carter",
    createdAt: minutesAgo(6),
  }),
  row({
    id: "0193a6f0-0000-7000-8000-000000000002",
    category: "lost_property",
    subject: "Scarf left in the balcony",
    createdAt: minutesAgo(180),
  }),
  row({
    id: "0193a6f0-0000-7000-8000-000000000003",
    status: "resolved",
    category: "complaint",
    subject: "Noise from the foyer during the second act",
    operatorName: "Sam Reed",
    createdAt: minutesAgo(3000),
  }),
];

const ALL: QueueFilters = { status: "all", type: "all" };

const render = (
  filters: QueueFilters = ALL,
  openId: string | null = null,
  items: QueueRow[] = QUEUE,
) =>
  renderToStaticMarkup(
    <OperatorQueue
      items={items}
      filters={filters}
      onFiltersChange={() => {}}
      openId={openId}
      now={NOW}
      onOpen={() => {}}
    />,
  );

// Visible text: tags removed, entities decoded, spaces collapsed.
const text = (html: string | undefined) =>
  (html ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

const rowButtons = (html: string) =>
  (html.match(/<ul\b[\s\S]*<\/ul>/)?.[0] ?? "").match(
    /<button\b[^>]*>[\s\S]*?<\/button>/g,
  ) ?? [];

const selects = (html: string) =>
  html.match(/<select\b[^>]*>[\s\S]*?<\/select>/g) ?? [];

const labelFor = (html: string, id: string) =>
  html.match(
    new RegExp(`<label[^>]*for="${id}"[^>]*>([\\s\\S]*?)</label>`),
  )?.[1];

describe("OperatorQueue", () => {
  it("has the heading 'Queue' with '· N of M' (shown of the whole queue)", () => {
    const html = render();
    const heading = html.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? "";
    expect(text(heading)).toBe("Queue · 3 of 3");
    const filtered = render({ status: "open", type: "all" });
    const filteredHeading =
      filtered.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? "";
    expect(text(filteredHeading)).toBe("Queue · 2 of 3");
  });

  it("has two native selects with visible labels and their options", () => {
    const html = render();
    const [status = "", type = ""] = selects(html);
    const statusId = status.match(/\bid="([^"]+)"/)?.[1] ?? "";
    const typeId = type.match(/\bid="([^"]+)"/)?.[1] ?? "";
    expect(text(labelFor(html, statusId) ?? "")).toBe("Status");
    expect(text(labelFor(html, typeId) ?? "")).toBe("Type");
    const options = (select: string) =>
      [...select.matchAll(/<option[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]);
    expect(options(status)).toEqual(["All", "Open", "In progress", "Resolved"]);
    expect(options(type)).toEqual(["All", "Handoffs", "Support tickets"]);
  });

  it("marks the selected filter values", () => {
    const [status = "", type = ""] = selects(
      render({ status: "resolved", type: "handoff" }),
    );
    expect(status).toMatch(/<option[^>]*value="resolved"[^>]*selected=""/);
    expect(type).toMatch(/<option[^>]*value="handoff"[^>]*selected=""/);
  });

  it("lists one button per ticket in the API's order with status, type, category, subject, customer and opened time", () => {
    const rows = rowButtons(render());
    expect(rows).toHaveLength(3);
    expect(text(rows[0])).toBe(
      "Open Handoff Other I'd like to talk to a person Emma Carter 6 minutes ago",
    );
    expect(text(rows[1])).toBe(
      "Open Support ticket Lost property Scarf left in the balcony Box Office Customer 3 hours ago",
    );
    expect(text(rows[2])).toMatch(
      /^Resolved Support ticket Complaint Noise from the foyer during the second act Box Office Customer /,
    );
  });

  it("shows only the rows that match the filters", () => {
    const rows = rowButtons(render({ status: "all", type: "handoff" }));
    expect(rows).toHaveLength(1);
    expect(text(rows[0])).toContain("I'd like to talk to a person");
  });

  it("marks only the open ticket's row aria-current", () => {
    const rows = rowButtons(render(ALL, QUEUE[1].id));
    expect(rows[1]).toContain('aria-current="true"');
    expect(rows[0]).not.toContain("aria-current");
    expect(rows[2]).not.toContain("aria-current");
    expect(rowButtons(render()).join("")).not.toContain("aria-current");
  });

  it("says when no ticket matches the filters", () => {
    const html = render({ status: "resolved", type: "handoff" });
    expect(text(html)).toContain("No tickets match these filters.");
    expect(rowButtons(html)).toHaveLength(0);
    expect(text(render())).not.toContain("No tickets match");
  });

  it("shows subjects as text", () => {
    const html = render(ALL, null, [
      row({
        subject: '<img src=x onerror="alert(1)">',
        customerName: "<b>X</b>",
      }),
    ]);
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("&lt;b&gt;X&lt;/b&gt;");
    expect(html).not.toMatch(/<img\b/);
    expect(html).not.toMatch(/<b>/);
  });
});

describe("StatusTag", () => {
  it("carries the status as a word in a frame; resolved is dashed", () => {
    const open = renderToStaticMarkup(<StatusTag status="open" />);
    const progress = renderToStaticMarkup(<StatusTag status="in_progress" />);
    const resolved = renderToStaticMarkup(<StatusTag status="resolved" />);
    expect(text(open)).toBe("Open");
    expect(text(progress)).toBe("In progress");
    expect(text(resolved)).toBe("Resolved");
    expect(open).toMatch(/class="[^"]*\bborder-gold\b/);
    expect(progress).toMatch(/class="[^"]*\bborder-paper\b/);
    expect(resolved).toMatch(/class="[^"]*\bborder-dashed\b/);
    expect(open).not.toMatch(/\bborder-dashed\b/);
  });
});
