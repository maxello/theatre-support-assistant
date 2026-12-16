// The own renderer for citation quotes (US-11c; SPEC §7.4, §8.4; Decision
// log "Markdown in chat"; DESIGN.md §5.13). Only the knowledge base's
// subset is read: paragraphs (blank-line blocks, single newlines joined with
// a space), `- ` lists, `1. ` lists and `**bold**`. A list marker counts only
// at the start of a line; a paragraph line followed directly by list lines is
// a paragraph, then a list. Anything else (HTML, links, headings, `* `,
// `1)`, `__`, escapes, indented or nested lines) stays plain text. The
// output is React elements and text nodes only: no raw HTML.

import type { ReactNode } from "react";

type Block =
  | { kind: "p"; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; start: number; items: string[] };

const BULLET = /^- (.*)$/;
const NUMBERED = /^(\d+)\. (.*)$/;

export function parseQuote(text: string): Block[] {
  const blocks: Block[] = [];
  // The open block a plain line continues; null after a blank line.
  let open: Block | null = null;

  const append = (current: string, line: string) =>
    current === "" ? line : `${current} ${line}`;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") {
      open = null;
      continue;
    }
    const bullet = BULLET.exec(raw);
    const numbered = bullet ? null : NUMBERED.exec(raw);
    if (bullet) {
      if (open?.kind === "ul") open.items.push(bullet[1].trim());
      else {
        open = { kind: "ul", items: [bullet[1].trim()] };
        blocks.push(open);
      }
    } else if (numbered) {
      if (open?.kind === "ol") open.items.push(numbered[2].trim());
      else {
        open = {
          kind: "ol",
          start: Number(numbered[1]),
          items: [numbered[2].trim()],
        };
        blocks.push(open);
      }
    } else if (open?.kind === "p") {
      open.text = append(open.text, line);
    } else if (open) {
      const last = open.items.length - 1;
      open.items[last] = append(open.items[last], line);
    } else {
      open = { kind: "p", text: line };
      blocks.push(open);
    }
  }
  return blocks;
}

// `**…**` pairs with text inside become strong; an unclosed `**` stays.
function inline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /\*\*(.+?)\*\*/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    nodes.push(
      <strong key={match.index} className="font-semibold">
        {match[1]}
      </strong>,
    );
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

const listItems = (items: string[]) =>
  items.map((item, index) => <li key={index}>{inline(item)}</li>);

export function QuoteMarkdown({ text }: { text: string }) {
  return parseQuote(text).map((block, index) => {
    if (block.kind === "p") return <p key={index}>{inline(block.text)}</p>;
    if (block.kind === "ul") {
      return (
        <ul
          key={index}
          className="list-outside list-disc pl-5 marker:text-paper"
        >
          {listItems(block.items)}
        </ul>
      );
    }
    return (
      <ol
        key={index}
        start={block.start === 1 ? undefined : block.start}
        className="list-outside list-decimal pl-5 marker:text-paper"
      >
        {listItems(block.items)}
      </ol>
    );
  });
}
