"use client";

import { ErrorMessage } from "@/components/layout/ErrorMessage/ErrorMessage";
import { DEFAULT_THEME } from "@/shared/theme";
import "@/styles/fonts";
import "@/styles/index.css";

/** An error above the signed-in screens. It replaces the root layout, so it brings the document and styles. */
export default function GlobalError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <html lang="en" data-theme={DEFAULT_THEME}>
      <body>
        <title>Something went wrong · Field Notes</title>
        <main>
          <ErrorMessage retry={retry} />
        </main>
      </body>
    </html>
  );
}
