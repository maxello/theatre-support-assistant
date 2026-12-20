import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";

// Agent core boundary (SPEC §5.2): no Next.js, no HTTP demo limits, no
// session reading (the userId comes from the caller).
const agentBoundary = {
  group: [
    "next",
    "next/*",
    "@/server/limits",
    "@/server/limits/*",
    "**/server/limits",
    "**/server/limits/*",
    "@/server/session",
    "@/server/session*",
    "**/server/session",
    "**/server/session*",
  ],
  message:
    "src/agent/ must not import next/*, the HTTP limits layer or the session module (SPEC §5.2).",
};

// The stub embedder is test-only (Decision log "US-14c scope" (2)).
const stubMessage =
  "The stub embedder is test-only: import it in *.test.ts files only.";
const stubEmbedder = {
  regex: "(^|/)embeddings/stub(\\.[cm]?[jt]s)?$",
  message: stubMessage,
};
const stubEmbedderSibling = {
  regex: "^\\./stub(\\.[cm]?[jt]s)?$",
  message: stubMessage,
};

const testFiles = ["**/*.test.{ts,tsx}"];
const restrictImports = (...patterns) => ({
  "no-restricted-imports": ["error", { patterns }],
});

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // For one file the last matching entry's options replace the earlier ones,
  // so every entry lists all the patterns that apply to its files.
  { ignores: testFiles, rules: restrictImports(stubEmbedder) },
  {
    files: ["src/server/embeddings/**"],
    ignores: testFiles,
    rules: restrictImports(stubEmbedder, stubEmbedderSibling),
  },
  { files: ["src/agent/**"], rules: restrictImports(agentBoundary) },
  {
    files: ["src/agent/**"],
    ignores: testFiles,
    rules: restrictImports(agentBoundary, stubEmbedder),
  },
  // Must stay last: turns off rules that conflict with Prettier.
  prettier,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated Prisma client (US-3a).
    "src/generated/**",
    // Test artifacts.
    "coverage/**",
    "playwright-report/**",
    "test-results/**",
    "blob-report/**",
  ]),
]);

export default eslintConfig;
