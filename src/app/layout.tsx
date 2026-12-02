import type { Metadata } from "next";
import "@fontsource/source-serif-4/500.css";
import "@fontsource/source-serif-4/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource-variable/archivo/wdth.css";
import "@fontsource/doto/500.css";
import "@fontsource/doto/700.css";
import "@fontsource/doto/800.css";
import "@fontsource-variable/bricolage-grotesque/standard.css";
import "@fontsource-variable/inter/standard.css";
import { currentTheme } from "@/server/auth/session";
import { THEME_FONT_PRELOADS } from "@/lib/theme-font-preloads";
import "@/styles/index.css";

export const metadata: Metadata = {
  title: "Field Notes",
  description: "Private trip planner",
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = await currentTheme();
  const preloads = THEME_FONT_PRELOADS[theme];
  return (
    <html lang="en" data-theme={theme}>
      <head>
        {preloads.map((href) => (
          <link key={href} rel="preload" href={href} as="font" type="font/woff2" crossOrigin="anonymous" />
        ))}
      </head>
      <body>{children}</body>
    </html>
  );
}
