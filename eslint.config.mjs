import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettier from "eslint-config-prettier/flat";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Agent core boundary (SPEC §5.2): no Next.js, no HTTP demo limits, no
    // session reading (the userId comes from the caller).
    files: ["src/agent/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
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
            },
          ],
        },
      ],
    },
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
