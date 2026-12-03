import type { Metadata } from "next";
import { Great_Vibes, Inter, Prata } from "next/font/google";
import "./globals.css";

// Fonts are downloaded at build time and self-hosted (no requests to Google
// from the browser). Latin and Cyrillic subsets, since replies may be in
// other languages (SPEC §9.1, DESIGN.md).
const prata = Prata({
  weight: "400",
  subsets: ["latin", "cyrillic"],
  display: "swap",
  variable: "--font-prata",
});

const greatVibes = Great_Vibes({
  weight: "400",
  subsets: ["latin", "cyrillic"],
  display: "swap",
  variable: "--font-great-vibes",
});

const inter = Inter({
  subsets: ["latin", "cyrillic"],
  display: "swap",
  variable: "--font-inter",
});

export const metadata: Metadata = {
  title: "Theatre Support Assistant",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${prata.variable} ${greatVibes.variable} ${inter.variable}`}
    >
      <body>{children}</body>
    </html>
  );
}
