// Reads and chunks the knowledge base files (SPEC §7.1; US-11a).

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { chunkMarkdown, type KbChunk } from "./chunk";

export interface KbFile {
  // e.g. "kb/tickets.md"
  source: string;
  markdown: string;
}

// The `*.md` files of `dir`, sorted by name.
export function readKbFiles(dir = "kb"): KbFile[] {
  const prefix = dir.replace(/\\/g, "/").replace(/\/+$/, "");
  return readdirSync(dir)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => ({
      source: `${prefix}/${name}`,
      markdown: readFileSync(path.join(dir, name), "utf8"),
    }));
}

// Chunks every file. Ids start with the file stem, and the chunker rejects
// duplicate sections within a file, so ids are unique across the files.
export function chunkKb(files: readonly KbFile[]): KbChunk[] {
  return files.flatMap((file) => chunkMarkdown(file.source, file.markdown));
}
