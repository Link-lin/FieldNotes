"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button, ButtonLink } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { Section } from "@/components/ui/Section/Section";
import { Tag } from "@/components/ui/Tag/Tag";
import { useToast } from "@/components/ui/Toast/Toast";
import { api } from "@/lib/api";
import type { GmailBannerStatus, GmailStatusDTO } from "@/shared/dto";
import styles from "./GmailSection.module.css";

type Props = {
  initialStatus: GmailStatusDTO;
  initialBanner: GmailBannerStatus | null;
};

const CONNECT_HREF = "/api/integrations/gmail/connect?returnTo=/settings";

/** GMAIL-1: opt-in read-only Gmail connection card on /settings. */
export function GmailSection({ initialStatus, initialBanner }: Props) {
  const router = useRouter();
  const toast = useToast();
  const [state, setState] = useState<GmailStatusDTO>(initialStatus);
  const [banner, setBanner] = useState<GmailBannerStatus | null>(initialBanner);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const connectLinkRef = useRef<HTMLAnchorElement | null>(null);

  async function handleDisconnect() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await api<void>("DELETE", "/api/integrations/gmail");
    setBusy(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setBanner(null);
    setState({
      available: state.available,
      status: "disconnected",
      email: null,
      connectedAt: null,
      lastUsedAt: null,
    });
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("gmail")) {
        url.searchParams.delete("gmail");
        window.history.replaceState({}, "", url.pathname + url.search + url.hash);
      }
    }
    toast({ message: "Gmail disconnected." });
    requestAnimationFrame(() => {
      if (connectLinkRef.current) {
        connectLinkRef.current.focus();
      } else {
        const heading = document.getElementById("settings-gmail");
        if (heading) {
          heading.setAttribute("tabindex", "-1");
          heading.focus();
        }
      }
    });
    router.refresh();
  }

  if (!state.available && state.status === "disconnected") {
    return (
      <Section as="h2" title="Gmail bookings" titleId="settings-gmail">
        <p className="note" data-gmail-status={state.status}>
          Gmail isn’t available on this server.
        </p>
      </Section>
    );
  }

  return (
    <Section as="h2" title="Gmail bookings" titleId="settings-gmail">
      <Card className={styles.card} data-gmail-status={state.status}>
        {banner === "connected" ? (
          <Banner tone="info" role="status">
            Gmail connected. You can scan booking confirmation emails from the AI Planner.
          </Banner>
        ) : banner === "cancelled" ? (
          <Banner tone="warn" role="status">
            Gmail connection was cancelled. Nothing was changed.
          </Banner>
        ) : banner === "error" ? (
          <Banner tone="danger" role="alert">
            Couldn’t connect Gmail. Try again.
          </Banner>
        ) : null}

        {error ? (
          <Banner tone="danger" role="alert">
            {error}
          </Banner>
        ) : null}

        <div className={styles.statusRow}>
          <div className={styles.meta}>
            <div className="cluster-sm">
              {state.status === "connected" ? (
                <Tag tone="booked">Connected</Tag>
              ) : state.status === "expired" ? (
                <Tag tone="need">Reconnect needed</Tag>
              ) : (
                <Tag tone="soft">Not connected</Tag>
              )}
              {state.email ? <span className={styles.email}>{state.email}</span> : null}
            </div>
            <p className={styles.intro}>
              {state.status === "connected"
                ? "The AI Planner can search this Gmail inbox for flight and hotel confirmations when you ask and stage updates for your review."
                : state.status === "expired"
                  ? "Your Gmail access expired. Reconnect to keep scanning booking emails, or disconnect to remove the link."
                  : "Optionally connect Gmail so the AI Planner can find booking confirmation emails and stage verified updates for your trips."}
            </p>
          </div>

          <div className={styles.actions}>
            {state.status === "disconnected" ? (
              <ButtonLink ref={connectLinkRef} native variant="fill" href={CONNECT_HREF}>
                Connect Gmail
              </ButtonLink>
            ) : state.status === "expired" ? (
              <>
                {state.available ? (
                  <ButtonLink native variant="fill" href={CONNECT_HREF}>
                    Reconnect Gmail
                  </ButtonLink>
                ) : null}
                <Button variant="outline" onClick={handleDisconnect} disabled={busy}>
                  {busy ? "Disconnecting…" : "Disconnect"}
                </Button>
              </>
            ) : (
              <Button variant="outline" onClick={handleDisconnect} disabled={busy}>
                {busy ? "Disconnecting…" : "Disconnect"}
              </Button>
            )}
          </div>
        </div>

        <p className={styles.privacy}>
          Read-only access to your Gmail account only. Emails found during a trip search are sent to your configured AI
          provider to extract booking details; raw emails are never saved in Field Notes, and other trip members cannot
          access your inbox.
        </p>
      </Card>
    </Section>
  );
}
