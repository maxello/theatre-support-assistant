import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  chunkMarkdown,
  KbFormatError,
  MAX_CHUNK_CHARS,
  type KbChunk,
} from "./chunk";

// US-11a AC2 (SPEC §7.2; Decision log "Markdown in chat"; plan D2, D3, Q1):
// the structural chunker. Files are split at H2; a section that fits in
// MAX_CHUNK_CHARS (subsections included) is one chunk, a longer one is
// split by subheading, and a leaf that is still too long by block. Lists
// (with a lead-in ending in ":") are never split.

const SRC = "kb/rules.md";
const md = (...lines: string[]) => lines.join("\n") + "\n";

// A sentence of `n` characters or a little more, no markdown.
const words = (n: number, word = "seat") =>
  `${Array.from({ length: Math.ceil(n / (word.length + 1)) }, () => word).join(" ")}.`;

const BASE = md(
  "# House rules",
  "",
  "Intro paragraph.",
  "",
  "## Returns",
  "",
  "You can return a ticket.",
  "",
  "A returned ticket is cancelled.",
  "",
  "## Cloakroom",
  "",
  "The cloakroom cannot accept:",
  "- suitcases",
  "- large bags",
  "",
  "Collect your coat the same day.",
);

const byId = (chunks: KbChunk[]) =>
  Object.fromEntries(chunks.map((c) => [c.id, c]));

describe("chunkMarkdown: structure", () => {
  it("C1: is deterministic", () => {
    const first = chunkMarkdown(SRC, BASE);
    expect(first.length).toBeGreaterThan(0);
    expect(chunkMarkdown(SRC, BASE)).toEqual(first);
  });

  it("C2: makes one chunk per short section, ids from the section path", () => {
    const chunks = chunkMarkdown(SRC, BASE);
    expect(
      chunks.map(({ id, source, sectionPath, text }) => ({
        id,
        source,
        sectionPath,
        text,
      })),
    ).toEqual([
      {
        id: "rules#0",
        source: SRC,
        sectionPath: ["House rules"],
        text: "Intro paragraph.",
      },
      {
        id: "rules/returns#0",
        source: SRC,
        sectionPath: ["House rules", "Returns"],
        text: "You can return a ticket.\n\nA returned ticket is cancelled.",
      },
      {
        id: "rules/cloakroom#0",
        source: SRC,
        sectionPath: ["House rules", "Cloakroom"],
        text: "The cloakroom cannot accept:\n- suitcases\n- large bags\n\nCollect your coat the same day.",
      },
    ]);
    for (const chunk of chunks) {
      expect(chunk.contentHash).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("C3: keeps ids and hashes when a section is added before or sections are reordered", () => {
    const base = byId(chunkMarkdown(SRC, BASE));
    expect(Object.keys(base)).toHaveLength(3);
    const added = BASE.replace(
      "## Returns",
      "## Parking\n\nThere is no car park.\n\n## Returns",
    );
    const reordered = md(
      "# House rules",
      "",
      "Intro paragraph.",
      "",
      "## Cloakroom",
      "",
      "The cloakroom cannot accept:",
      "- suitcases",
      "- large bags",
      "",
      "Collect your coat the same day.",
      "",
      "## Returns",
      "",
      "You can return a ticket.",
      "",
      "A returned ticket is cancelled.",
    );
    for (const variant of [added, reordered]) {
      const other = byId(chunkMarkdown(SRC, variant));
      for (const [id, chunk] of Object.entries(base)) {
        expect(other[id], id).toEqual(chunk);
      }
    }
    expect(byId(chunkMarkdown(SRC, added))["rules/parking#0"]).toBeDefined();
  });

  it("C4: prepends the section path to the index text", () => {
    const returns = byId(chunkMarkdown(SRC, BASE))["rules/returns#0"];
    expect(returns).toBeDefined();
    expect(returns.indexText).toBe(
      "House rules > Returns\n\nYou can return a ticket.\n\nA returned ticket is cancelled.",
    );
    expect(returns.text).not.toContain("House rules");
  });
});

describe("chunkMarkdown: merging and splitting", () => {
  it("C5: merges a section whose small subsections fit, subheadings in bold", () => {
    const doc = md(
      "# House rules",
      "",
      "## Visiting",
      "",
      "### Cloakroom",
      "",
      "The cloakroom is free.",
      "",
      "### Parking",
      "",
      "There is no car park.",
    );
    const chunks = chunkMarkdown(SRC, doc);
    expect(chunks.map((c) => c.id)).toEqual(["rules/visiting#0"]);
    expect(chunks[0].sectionPath).toEqual(["House rules", "Visiting"]);
    expect(chunks[0].text).toBe(
      "**Cloakroom**\n\nThe cloakroom is free.\n\n**Parking**\n\nThere is no car park.",
    );
  });

  it("C6: splits a long section by its subheadings", () => {
    const cloakroom = words(450, "coat");
    const parking = words(450, "car");
    const doc = md(
      "# House rules",
      "",
      "## Visiting",
      "",
      "Before you come.",
      "",
      "### Cloakroom",
      "",
      cloakroom,
      "",
      "### Parking",
      "",
      parking,
    );
    const chunks = chunkMarkdown(SRC, doc);
    expect(chunks.map((c) => [c.id, c.sectionPath, c.text])).toEqual([
      ["rules/visiting#0", ["House rules", "Visiting"], "Before you come."],
      [
        "rules/visiting/cloakroom#0",
        ["House rules", "Visiting", "Cloakroom"],
        cloakroom,
      ],
      [
        "rules/visiting/parking#0",
        ["House rules", "Visiting", "Parking"],
        parking,
      ],
    ]);
  });

  it("C7: splits a long leaf section into one chunk per block", () => {
    const a = words(350, "alpha");
    const b = words(350, "beta");
    const c = words(350, "gamma");
    const doc = md("# House rules", "", "## Returns", "", a, "", b, "", c);
    expect(a.length + b.length + c.length).toBeGreaterThan(MAX_CHUNK_CHARS);
    expect(
      chunkMarkdown(SRC, doc).map((chunk) => [chunk.id, chunk.text]),
    ).toEqual([
      ["rules/returns#0", a],
      ["rules/returns#1", b],
      ["rules/returns#2", c],
    ]);
  });

  it("C8: never splits a list, and keeps its lead-in with it", () => {
    const items = Array.from(
      { length: 12 },
      (_, i) => `- item ${i + 1} ${words(70, "bag")}`,
    );
    const list = items.join("\n");
    expect(list.length).toBeGreaterThan(MAX_CHUNK_CHARS);
    const before = words(300, "alpha");
    const doc = md(
      "# House rules",
      "",
      "## Cloakroom",
      "",
      before,
      "",
      "The cloakroom cannot accept:",
      ...items,
      "",
      "1. first step",
      "2. second step",
    );
    const chunks = chunkMarkdown(SRC, doc);
    expect(chunks.map((chunk) => [chunk.id, chunk.text])).toEqual([
      ["rules/cloakroom#0", before],
      ["rules/cloakroom#1", `The cloakroom cannot accept:\n${list}`],
      ["rules/cloakroom#2", "1. first step\n2. second step"],
    ]);
  });

  it("C9: changing one paragraph changes exactly one chunk, ids unchanged", () => {
    const a = words(350, "alpha");
    const b = words(350, "beta");
    const c = words(350, "gamma");
    const doc = md(
      "# House rules",
      "",
      "Intro paragraph.",
      "",
      "## Returns",
      "",
      a,
      "",
      b,
      "",
      c,
      "",
      "## Cloakroom",
      "",
      "The cloakroom is free.",
    );
    const edits = [
      doc.replace(b, b.replace("beta.", "delta.")),
      doc.replace("The cloakroom is free.", "The cloakroom is free of charge."),
      doc.replace("Intro paragraph.", "Intro paragraph, edited."),
    ];
    const base = chunkMarkdown(SRC, doc);
    expect(base).toHaveLength(5);
    for (const edited of edits) {
      const after = chunkMarkdown(SRC, edited);
      expect(after.map((x) => x.id)).toEqual(base.map((x) => x.id));
      const changed = after.filter(
        (x, i) => x.contentHash !== base[i].contentHash,
      );
      expect(changed).toHaveLength(1);
    }
  });
});

describe("chunkMarkdown: only the markdown subset", () => {
  // The bad line is line 5 of the file.
  const withLine = (line: string) => md("# T", "", "## S", "", line);

  it.each([
    ["a table", "| a | b |"],
    ["a link", "See [the rules](rules.md)."],
    ["square brackets", "Use [this] one."],
    ["an image", "![map](map.png)"],
    ["inline code", "Use `code` here."],
    ["a code fence", "```"],
    ["HTML", "<b>bold</b>"],
    ["a * bullet", "* item"],
    ["a + bullet", "+ item"],
    ["underscore emphasis", "A _soft_ rule."],
    ["star italics", "A *soft* rule."],
    ["unbalanced bold", "An **open rule."],
    ["a blockquote", "> quoted"],
    ["a horizontal rule", "---"],
    ["a setext underline", "==="],
    ["an H4 heading", "#### Deep"],
    ["an indented line", "    indented code"],
    ["a backslash escape", "A \\* star."],
  ])("C10: rejects %s, naming the file and line", (_label, line) => {
    expect(() => chunkMarkdown(SRC, withLine(line))).toThrow(KbFormatError);
    expect(() => chunkMarkdown(SRC, withLine(line))).toThrow(
      /^kb\/rules\.md:5: /,
    );
  });

  it.each([
    ["a nested list", md("# T", "", "## S", "", "- a", "  - b"), 6],
    ["a file not starting with an H1", md("## S", "", "Text."), 1],
    ["a second H1", md("# T", "", "Text.", "", "# U", "", "More."), 5],
    ["an H3 before any H2", md("# T", "", "### S", "", "Text."), 3],
    ["an empty section", md("# T", "", "## S", "", "## U", "", "Text."), 3],
    [
      "a duplicate section",
      md("# T", "", "## S", "", "Text.", "", "## S", "", "More."),
      7,
    ],
  ])("C11: rejects %s, naming the file and line", (_label, doc, line) => {
    expect(() => chunkMarkdown(SRC, doc)).toThrow(KbFormatError);
    expect(() => chunkMarkdown(SRC, doc)).toThrow(
      new RegExp(`^kb/rules\\.md:${line}: `),
    );
  });

  it("C12: accepts bold, - and 1. lists", () => {
    const doc = md(
      "# T",
      "",
      "## S",
      "",
      "Up to **48 hours** before.",
      "",
      "- one",
      "- two",
      "",
      "1. first",
      "2. second",
    );
    expect(chunkMarkdown(SRC, doc).map((c) => c.text)).toEqual([
      "Up to **48 hours** before.\n\n- one\n- two\n\n1. first\n2. second",
    ]);
  });
});

// US-11a review, findings 2 and 3.
describe("chunkMarkdown: review fixes (US-11a)", () => {
  it("C15: rejects markup in a heading, naming the file and line", () => {
    const doc = md(
      "# House rules",
      "",
      "## Visiting",
      "",
      "Intro.",
      "",
      "### **Cloakroom**",
      "",
      "The cloakroom is free.",
    );
    expect(() => chunkMarkdown(SRC, doc)).toThrow(KbFormatError);
    expect(() => chunkMarkdown(SRC, doc)).toThrow(/^kb\/rules\.md:7: /);
  });

  it("C16: rejects a file with only a # title, naming line 1", () => {
    expect(() => chunkMarkdown(SRC, md("# Only a title"))).toThrow(
      KbFormatError,
    );
    expect(() => chunkMarkdown(SRC, md("# Only a title", ""))).toThrow(
      /^kb\/rules\.md:1: /,
    );
  });
});

describe("the real knowledge base", () => {
  const dir = path.join(process.cwd(), "kb");
  const files = readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort();

  it("C13: has 2-3 files", () => {
    expect(files.length).toBeGreaterThanOrEqual(2);
    expect(files.length).toBeLessThanOrEqual(3);
  });

  it.each(files)(
    "C14: %s chunks without error into safe, unique ids",
    (name) => {
      const chunks = chunkMarkdown(
        `kb/${name}`,
        readFileSync(path.join(dir, name), "utf8"),
      );
      expect(chunks.length).toBeGreaterThan(0);
      const ids = chunks.map((c) => c.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) {
        expect(id.startsWith(`${name.replace(/\.md$/, "")}`)).toBe(true);
        expect(id).toMatch(/^[a-z0-9-]+(\/[a-z0-9-]+)*#\d+$/);
      }
    },
  );
});
