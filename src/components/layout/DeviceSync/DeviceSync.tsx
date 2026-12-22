"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button } from "@/components/ui/Button/Button";
import { useToast } from "@/components/ui/Toast/Toast";
import { copyToClipboard } from "@/lib/clipboard";
import { useOnline } from "@/lib/connection";
import { plural } from "@/lib/format";
import { forgetSavedTrips } from "@/lib/offline/device";
import { saveAll } from "@/lib/offline/save";
import { savedNavigation } from "@/lib/offline/saved-navigation";
import { askQuestion, onOutbox, outbox, useOutbox, useUnstored } from "@/lib/outbox-client";
import { conflictNotice } from "@/lib/outbox-view";
import { isStuck, type Entry } from "@/lib/outbox";
import styles from "./DeviceSync.module.css";

const WHOSE = "fn-user";

/** Another person's saved trips and waiting changes never outlive their being signed in here. */
async function takeOver(userId: string) {
  let before: string | null = null;
  try {
    before = localStorage.getItem(WHOSE);
    localStorage.setItem(WHOSE, userId);
  } catch {
    // Refused or full storage holds nothing to take over.
  }
  outbox.setUser(userId);
  // Another person's entries are never sent as this one; they are removed all the same.
  if (before && before !== userId) await Promise.all([forgetSavedTrips(), outbox.clearOthers(userId)]);
  await outbox.flush();
}

const describe = (entry: Entry) => `${entry.tripTitle}: ${entry.label}`;

const why = (entry: Entry) =>
  entry.problem && entry.problem.kind !== "conflict" ? entry.problem.reason : "The server keeps failing on it.";

/**
 * TRIP-13: what a signed-in page does for working without internet: the service worker, saving trips ahead, sending
 * what waits, and saying what could not be saved.
 */
export function DeviceSync({ userId }: { userId: string }) {
  const toast = useToast();
  const online = useOnline();
  const failed = useOutbox().filter(
    (e) => e.userId === userId && (e.problem?.kind === "lost" || e.problem?.kind === "rejected" || isStuck(e)),
  );
  const unstored = useUnstored();
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => savedNavigation.shown(pathname), [pathname]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    // The worker serves build files cache-first. Only production names them by content, so in development it would go
    // on serving old code; a worker left from an earlier run is removed.
    const { serviceWorker } = navigator;
    if (process.env.NODE_ENV === "production") serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
    else void serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister())));
  }, []);

  useEffect(() => {
    void takeOver(userId);
  }, [userId]);

  useEffect(() => {
    if (online) void saveAll();
  }, [online]);

  // One toast says both what got through and what needs an answer, so that the first never hides the second.
  useEffect(
    () =>
      onOutbox(async (event) => {
        if (event.type === "saved" || (event.type === "problem" && event.entry.problem?.kind !== "conflict")) return;
        const saved = event.type === "flushed" ? `Back online. ${plural(event.saved, "change")} saved.` : "";
        const asked = (await outbox.entries()).filter((e) => e.userId === userId && e.problem?.kind === "conflict");
        const latest = asked.at(-1);
        if (!latest) {
          if (saved) toast({ message: saved });
          return;
        }
        toast({
          message: [saved, conflictNotice(asked)].filter(Boolean).join(" "),
          actionLabel: "Answer",
          onAction: () => {
            askQuestion(latest);
            const trip = `/trips/${latest.tripId}`;
            if (window.location.pathname !== trip) router.push(trip);
          },
        });
      }),
    [toast, userId, router],
  );

  const keepOpen = unstored ? (
    <Banner tone="warn" className={styles.failed} data-unstored data-print-hide>
      <p>This browser can’t store changes. Keep this page open until they are sent.</p>
    </Banner>
  ) : null;

  if (!failed.length) return keepOpen;
  const list = (
    <Banner tone="danger" role="alert" className={styles.failed} data-unsaved data-print-hide>
      <p>
        {plural(failed.length, "change")} couldn’t be saved. {why(failed[0]!)}
      </p>
      <ul>
        {failed.map((entry) => (
          <li key={entry.id}>{describe(entry)}</li>
        ))}
      </ul>
      <div className={styles.actions}>
        {failed.some(isStuck) ? (
          <Button variant="quiet" onClick={() => void outbox.tryAgain()}>
            Try again
          </Button>
        ) : null}
        <Button
          variant="quiet"
          onClick={() =>
            void copyToClipboard(failed.map(describe).join("\n")).then((copied) =>
              toast({ message: copied ? "Copied." : "Couldn’t access the clipboard.", quiet: true }),
            )
          }
        >
          Copy
        </Button>
        <Button variant="quiet" onClick={() => failed.forEach((e) => void outbox.dismiss(e.id))}>
          Dismiss
        </Button>
      </div>
    </Banner>
  );
  return (
    <>
      {keepOpen}
      {list}
    </>
  );
}
