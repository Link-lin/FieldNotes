"use client";

import { useId, useState } from "react";
import { REMINDER_LEAD_DAYS, type AccountPreferencesDTO, type ReminderLeadDays } from "@/shared/dto";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { Field } from "@/components/ui/Field/Field";
import { Section } from "@/components/ui/Section/Section";
import { Tag } from "@/components/ui/Tag/Tag";
import { api } from "@/lib/api";
import { plural } from "@/lib/format";
import styles from "./RemindersSection.module.css";

type Props = {
  initialPreferences: AccountPreferencesDTO;
};

/** BOOK-5: opt-in per-account booking-due email reminder preferences card on /settings. */
export function RemindersSection({ initialPreferences }: Props) {
  const idPrefix = useId();
  const [prefs, setPrefs] = useState<AccountPreferencesDTO>(initialPreferences);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastAttempt, setLastAttempt] = useState<{
    bookingRemindersEnabled: boolean;
    reminderLeadDays: ReminderLeadDays;
  } | null>(null);

  const canEnable = prefs.mailConfigured && prefs.emailAvailable;
  const toggleId = `${idPrefix}-enabled`;
  const leadId = `${idPrefix}-lead`;

  async function savePreferences(next: { bookingRemindersEnabled: boolean; reminderLeadDays: ReminderLeadDays }) {
    if (saving) return;
    setSaving(true);
    setError(null);
    setStatusMsg("Saving…");
    setLastAttempt(next);
    const res = await api<AccountPreferencesDTO>("PATCH", "/api/account/preferences", next);
    setSaving(false);
    if (!res.ok) {
      setStatusMsg(null);
      setError(res.fields[0]?.message ?? res.message);
      return;
    }
    setPrefs(res.data);
    setLastAttempt(null);
    setStatusMsg("Saved");
  }

  return (
    <Section as="h2" title="Booking reminders" titleId="settings-reminders">
      <Card className={styles.card} data-reminders-section>
        {error ? (
          <Banner tone="danger" role="alert" className={styles.errorBanner}>
            <span>{error}</span>
            {lastAttempt ? (
              <Button variant="quiet" onClick={() => void savePreferences(lastAttempt)} disabled={saving}>
                Try again
              </Button>
            ) : null}
          </Banner>
        ) : null}

        <div className={styles.statusLine}>
          {!canEnable ? (
            <Tag tone="soft">Unavailable</Tag>
          ) : prefs.bookingRemindersEnabled ? (
            <Tag tone="booked">Enabled</Tag>
          ) : (
            <Tag tone="soft">Off</Tag>
          )}
          {statusMsg ? (
            <span className={styles.saveStatus} role="status" aria-live="polite" data-reminders-status>
              {statusMsg}
            </span>
          ) : null}
        </div>

        <p className={styles.intro}>
          Get a quiet email digest when a booking deadline on a trip you own or edit is coming up, due today, or
          overdue.
        </p>

        {!prefs.mailConfigured ? (
          <Banner tone="info" role="note" data-reminders-unavailable>
            Outgoing email isn&apos;t configured on this server, so booking-due email reminders are unavailable.
          </Banner>
        ) : !prefs.emailAvailable ? (
          <Banner tone="info" role="note" data-reminders-unavailable>
            Connect a sign-in method with an email address (such as Google) before turning on booking reminders.
          </Banner>
        ) : null}

        <div className={styles.controls} data-disabled={!canEnable ? "true" : undefined}>
          <label htmlFor={toggleId} className={styles.toggleRow}>
            <input
              id={toggleId}
              type="checkbox"
              checked={prefs.bookingRemindersEnabled}
              disabled={!canEnable || saving}
              onChange={(e) =>
                void savePreferences({
                  bookingRemindersEnabled: e.target.checked,
                  reminderLeadDays: prefs.reminderLeadDays,
                })
              }
              data-reminders-toggle
            />
            <span className={styles.toggleText}>
              <strong>Email me about upcoming booking deadlines</strong>
              <span className={styles.toggleHint}>
                Sent at most once per deadline; never includes confirmation codes, notes, or prices.
              </span>
            </span>
          </label>

          <Field label="Remind me" htmlFor={leadId} className={styles.leadField}>
            <select
              id={leadId}
              value={prefs.reminderLeadDays}
              disabled={!canEnable || saving || !prefs.bookingRemindersEnabled}
              onChange={(e) =>
                void savePreferences({
                  bookingRemindersEnabled: prefs.bookingRemindersEnabled,
                  reminderLeadDays: Number(e.target.value) as ReminderLeadDays,
                })
              }
              data-reminders-lead
            >
              {REMINDER_LEAD_DAYS.map((days) => (
                <option key={days} value={days}>
                  {plural(days, "day")} before due date
                </option>
              ))}
            </select>
          </Field>
        </div>
      </Card>
    </Section>
  );
}
