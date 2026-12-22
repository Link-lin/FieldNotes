"use client";

import { ErrorMessage } from "@/components/layout/ErrorMessage/ErrorMessage";

export default function ScreenError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return <ErrorMessage retry={retry} />;
}
