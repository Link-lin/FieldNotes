"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { TrashIcon } from "@/components/ui/Icon/icons";
import { Section } from "@/components/ui/Section/Section";
import { Tag } from "@/components/ui/Tag/Tag";
import { cx } from "@/lib/cx";
import { plural } from "@/lib/format";
import type { AccountPreferencesDTO, GmailBannerStatus, GmailStatusDTO } from "@/shared/dto";
import { DeleteAccountDialog } from "./DeleteAccountDialog/DeleteAccountDialog";
import { GmailSection } from "./GmailSection/GmailSection";
import { RemindersSection } from "./RemindersSection/RemindersSection";
import { ThemePicker } from "./ThemePicker/ThemePicker";
import styles from "./SettingsPage.module.css";

/** One way of signing in, whether this account has it, and the action that starts connecting it. */
export type SignInMethod = { name: string; connected: boolean; connect: () => Promise<void> };

/** The ways of signing in the host has set up (Google first), and whether the account has an email address. */
export type SignInMethods = { options: SignInMethod[]; hasEmail: boolean };

type Props = {
  name: string;
  email: string;
  ownedCount: number;
  sharedCount: number;
  /** Non-null when Apple or WeChat is configured alongside Google (ACCESS-12). */
  methods: SignInMethods | null;
  gmailStatus: GmailStatusDTO;
  gmailBanner: GmailBannerStatus | null;
  preferences: AccountPreferencesDTO;
};

/** THEME-3, GMAIL-1, BOOK-5, ACCESS-10, ACCESS-12: theme picker, Gmail bookings, reminders, sign-in methods, and account deletion. */
export function SettingsPage({
  name,
  email,
  ownedCount,
  sharedCount,
  methods,
  gmailStatus,
  gmailBanner,
  preferences,
}: Props) {
  const [confirming, setConfirming] = useState(false);
  const deleteButtonRef = useRef<HTMLButtonElement | null>(null);

  const googleConnected = methods?.options.some((r) => r.name === "Google" && r.connected) ?? false;
  const appleConfigured = methods?.options.some((r) => r.name === "Apple") ?? false;

  return (
    <main className={styles.page}>
      <header className={styles.head}>
        <Link className={cx("mono", styles.back)} href="/">
          ← All trips
        </Link>
        <h1 tabIndex={-1} className={styles.title}>
          Settings
        </h1>
      </header>

      <Section as="h2" title="Appearance" titleId="settings-appearance">
        <Card className={styles.card}>
          <p className={styles.intro}>
            Choose how Field Notes looks. Your choice applies immediately and follows your account across devices.
          </p>
          <ThemePicker />
          <div id="theme-toast-slot" className={styles.toastSlot} />
        </Card>
      </Section>

      <GmailSection initialStatus={gmailStatus} initialBanner={gmailBanner} />

      <RemindersSection initialPreferences={preferences} />

      {methods ? (
        <Section as="h2" title="Sign-in methods" titleId="settings-signin">
          <Card className={styles.card}>
            <p className={styles.intro}>
              Connect another way to sign in. Each one opens the same account and the same trips.
            </p>
            <ul className={styles.methods}>
              {methods.options.map((r) => (
                <li key={r.name} className={styles.method}>
                  <span className={styles.methodName}>{r.name}</span>
                  {r.connected ? (
                    <Tag tone="soft">Connected</Tag>
                  ) : (
                    <form action={r.connect}>
                      <Button variant="outline" type="submit" aria-label={`Connect ${r.name}`}>
                        Connect
                      </Button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
            {!methods.hasEmail && !googleConnected ? (
              <p className="note">
                Connecting Google{appleConfigured ? ", or Apple with your email shared," : ""} gives this account an
                email address, so you can be invited by email.
              </p>
            ) : null}
          </Card>
        </Section>
      ) : null}

      <Section as="h2" title="Account" titleId="settings-account">
        <Card className={styles.card}>
          <div className={styles.identity}>
            <b className={styles.accountName}>{name}</b>
            {email ? <span className={styles.email}>{email}</span> : null}
            <span className={cx("mono", styles.counts)}>
              Owner of {plural(ownedCount, "trip")} · invited to {sharedCount}
            </span>
          </div>
          <div className={styles.dangerRow}>
            <p className={styles.dangerNote}>
              Sign out, remove your sign-in identity, and choose what happens to any trips you own.
            </p>
            <Button
              ref={deleteButtonRef}
              className={styles.dangerAction}
              variant="danger"
              onClick={() => setConfirming(true)}
            >
              <TrashIcon /> Delete my account
            </Button>
          </div>
        </Card>
      </Section>

      {confirming ? (
        <DeleteAccountDialog onClose={() => setConfirming(false)} returnFocus={() => deleteButtonRef.current} />
      ) : null}
    </main>
  );
}
