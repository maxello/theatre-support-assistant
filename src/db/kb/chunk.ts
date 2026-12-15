// Structural chunker for the knowledge base (SPEC §7.2; US-11a; Decision
// log "Markdown in chat"). Pure and deterministic: the same file always
// gives the same chunks.
//
// The markdown subset: one `#` title, `##` sections, `###` subsections,
// paragraphs, `- ` and `1. ` single-line list items, `**bold**`. Anything
// else is a KbFormatError naming the file and line, never a silent pass.
//
// Chunks: a file is always split at its `##` sections (the text under the
// title is its own chunk). A section whose whole text, subsections
// included, fits in MAX_CHUNK_CHARS is one chunk; its subheadings become
// bold paragraphs, so a quote needs no heading markup. A longer section is
// split by its subheadings; a leaf that is still too long gives one chunk
// per block. A block is a paragraph or a list, and a paragraph ending in
// ":" is kept with the list after it, so lists are never split. No overlap.
//
// Ids: `<file-stem>/<h2-slug>[/<h3-slug>]#<n>`, where n is the chunk's
// index within its own section, so ids never depend on other sections.

import { createHash } from "node:crypto";

export const MAX_CHUNK_CHARS = 800;

export interface KbChunk {
  // `<file-stem>/<h2-slug>[/<h3-slug>]#<n>`
  id: string;
  // e.g. "kb/tickets.md"
  source: string;
  // [H1, H2?, H3?]
  sectionPath: string[];
  // Verbatim markdown body (what 11b quotes).
  text: string;
  // The section path prepended to the text: what the index and model see.
  indexText: string;
  // sha256 hex of [sectionPath, text].
  contentHash: string;
}

// Markdown outside the subset, or a broken structure: `<source>:<line>: <reason>`.
export class KbFormatError extends Error {
  name = "KbFormatError";
  constructor(source: string, line: number, reason: string) {
    super(`${source}:${line}: ${reason}`);
  }
}

interface Section {
  title: string;
  line: number;
  // Slugs from the file stem down: ["tickets", "returning-a-ticket"].
  slugs: string[];
  path: string[];
  blocks: string[];
  children: Section[];
}

const slugify = (title: string) =>
  title
    .toLowerCase()
    .replace(/\*\*/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

// Inline markup outside the subset, or null.
function inlineProblem(text: string): string | null {
  if (text.includes("|")) return "tables are not allowed";
  if (text.includes("`")) return "code is not allowed";
  if (text.includes("![")) return "images are not allowed";
  if (text.includes("[") || text.includes("]")) {
    return "links and square brackets are not allowed";
  }
  if (text.includes("<") || text.includes(">")) return "HTML is not allowed";
  if (text.includes("\\")) return "backslash escapes are not allowed";
  if (text.includes("_")) return "underscore emphasis is not allowed";
  if (text.replace(/\*\*[^*\n]+?\*\*/g, "").includes("*")) {
    return "only **bold** emphasis is allowed";
  }
  return null;
}

// Whole-line markup outside the subset, or null.
function lineProblem(line: string): string | null {
  if (/^\s/.test(line)) {
    return "indented lines are not allowed (nested lists or code)";
  }
  if (/^(```|~~~)/.test(line)) return "code is not allowed";
  if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
    return "horizontal rules are not allowed";
  }
  if (/^=+\s*$/.test(line)) return "underlined headings are not allowed";
  if (/^>/.test(line)) return "blockquotes are not allowed";
  if (/^[*+]\s/.test(line)) return "only - and 1. lists are allowed";
  if (/^#{4,}/.test(line)) {
    return "headings deeper than ### are not allowed";
  }
  if (/^#/.test(line) && !/^#{1,3} \S/.test(line)) {
    return "a heading needs a space and a title after the #";
  }
  return null;
}

const LIST_ITEM = /^(- |\d+\. )(.+)$/;

function parse(source: string, markdown: string): Section {
  const stem = (source.split("/").pop() ?? source).replace(/\.md$/, "");
  const lines = markdown.split("\n").map((line) => line.replace(/\r$/, ""));
  const fail = (line: number, reason: string): never => {
    throw new KbFormatError(source, line, reason);
  };

  let root: Section | null = null;
  let h2: Section | null = null;
  let current: Section | null = null;
  // The block being read: its lines and whether it is a list.
  let block: string[] = [];
  let blockIsList = false;
  const seen = new Set<string>();

  const endBlock = () => {
    if (block.length === 0 || !current) return;
    const text = block.join("\n");
    const previous = current.blocks.at(-1);
    // A lead-in paragraph ending in ":" stays with its list.
    if (blockIsList && previous !== undefined && /:$/.test(previous)) {
      current.blocks[current.blocks.length - 1] = `${previous}\n${text}`;
    } else {
      current.blocks.push(text);
    }
    block = [];
    blockIsList = false;
  };

  // Every section below the title needs text or subsections.
  const assertNotEmpty = (section: Section) => {
    for (const child of section.children) {
      if (child.blocks.length === 0 && child.children.length === 0) {
        fail(child.line, "empty section");
      }
      assertNotEmpty(child);
    }
  };

  lines.forEach((line, index) => {
    const n = index + 1;
    if (line.trim() === "") {
      endBlock();
      return;
    }
    const problem = lineProblem(line);
    if (problem) fail(n, problem);

    const heading = /^(#{1,3}) (.+)$/.exec(line);
    const content = heading ? heading[2] : (LIST_ITEM.exec(line)?.[2] ?? line);
    const inline = inlineProblem(content);
    if (inline) fail(n, inline);

    if (!root && !(heading && heading[1] === "#")) {
      fail(n, "the file must start with a # title");
    }

    if (heading) {
      endBlock();
      const level = heading[1].length;
      const title = heading[2].trim();
      // Titles become section paths and bold subheadings: plain text only.
      if (title.includes("*")) fail(n, "headings cannot contain markup");
      const slug = slugify(title);
      if (level === 1) {
        if (root) fail(n, "only one # title is allowed");
        root = {
          title,
          line: n,
          slugs: [stem],
          path: [title],
          blocks: [],
          children: [],
        };
        current = root;
        return;
      }
      if (!slug) fail(n, "a heading needs letters or digits");
      if (level === 3 && !h2) fail(n, "a ### heading needs a ## section first");
      const parent = level === 2 ? root! : h2!;
      const section: Section = {
        title,
        line: n,
        slugs: [...parent.slugs, slug],
        path: [...parent.path, title],
        blocks: [],
        children: [],
      };
      const key = section.slugs.join("/");
      if (seen.has(key)) fail(n, `duplicate section "${title}"`);
      seen.add(key);
      parent.children.push(section);
      if (level === 2) h2 = section;
      current = section;
      return;
    }

    const isList = LIST_ITEM.test(line);
    if (block.length > 0 && isList !== blockIsList) endBlock();
    blockIsList = isList;
    block.push(line);
  });
  endBlock();

  if (!root) fail(1, "the file must start with a # title");
  const file = root! as Section;
  if (file.blocks.length === 0 && file.children.length === 0) {
    fail(file.line, "the file has no text or sections");
  }
  assertNotEmpty(file);
  return file;
}

// The whole section as one text: its blocks, then each subsection with its
// title as a bold paragraph.
function mergedText(section: Section): string {
  return [
    ...section.blocks,
    ...section.children.flatMap((child) => [
      `**${child.title}**`,
      mergedText(child),
    ]),
  ].join("\n\n");
}

function makeChunk(
  source: string,
  section: Section,
  index: number,
  text: string,
): KbChunk {
  return {
    id: `${section.slugs.join("/")}#${index}`,
    source,
    sectionPath: section.path,
    text,
    indexText: `${section.path.join(" > ")}\n\n${text}`,
    contentHash: createHash("sha256")
      .update(JSON.stringify([section.path, text]))
      .digest("hex"),
  };
}

// The section's own blocks: one chunk if they fit, else one per block.
function ownChunks(source: string, section: Section): KbChunk[] {
  if (section.blocks.length === 0) return [];
  const text = section.blocks.join("\n\n");
  if (text.length <= MAX_CHUNK_CHARS) {
    return [makeChunk(source, section, 0, text)];
  }
  return section.blocks.map((block, i) => makeChunk(source, section, i, block));
}

function sectionChunks(source: string, section: Section): KbChunk[] {
  const whole = mergedText(section);
  if (whole.length <= MAX_CHUNK_CHARS) {
    return [makeChunk(source, section, 0, whole)];
  }
  return [
    ...ownChunks(source, section),
    ...section.children.flatMap((child) => sectionChunks(source, child)),
  ];
}

export function chunkMarkdown(source: string, markdown: string): KbChunk[] {
  const root = parse(source, markdown);
  return [
    ...ownChunks(source, root),
    ...root.children.flatMap((section) => sectionChunks(source, section)),
  ];
}
