"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  MAX_CHAT_MESSAGE_CHARS,
  MAX_INITIAL_ITEMS,
  MAX_INITIAL_MESSAGES,
  type AiMoney,
  type DraftTripState,
  type ProposalOp,
  type SetTripDetailsOp,
} from "@/shared/ai-chat";
import type { FieldError, PlaceDTO, TripSummaryDTO } from "@/shared/dto";
import { formatMoney } from "@/shared/money";
import { createTripSchema, toFieldErrors } from "@/shared/schemas";
import { Button } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { defaultCurrency } from "@/components/ui/CurrencyOptions/CurrencyOptions";
import { DestinationInput } from "@/components/ui/DestinationInput/DestinationInput";
import { SectionFrame } from "@/components/ui/EditSection/EditSection";
import { Field, FieldGrid, FormError } from "@/components/ui/Field/Field";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { SegmentedControl } from "@/components/ui/SegmentedControl/SegmentedControl";
import { Tag } from "@/components/ui/Tag/Tag";
import { TimeZoneSelect } from "@/components/ui/TimeZoneSelect/TimeZoneSelect";
import { useToast } from "@/components/ui/Toast/Toast";
import { AiChatPanel } from "@/features/trips/AiChatPanel/AiChatPanel";
import { api } from "@/lib/api";
import { browserZone, useClientValue } from "@/lib/client-value";
import { cx } from "@/lib/cx";
import { dateRangeLabel, plural } from "@/lib/format";
import { ProposedItinerary, type DraftItemEntry } from "./ProposedItinerary/ProposedItinerary";
import styles from "./NewTripWorkspace.module.css";

type Props = {
  aiConfigured: boolean;
  recentCurrencies: string[];
};

type MobilePane = "plan" | "chat";

type ProposedTripDetails = {
  summary: string;
  title?: string;
  destination?: string;
  startDate?: string;
  endDate?: string;
  timeZone?: string;
  budget?: AiMoney | null;
};

function mergeProposedDetails(
  prev: ProposedTripDetails | null,
  op: SetTripDetailsOp,
  summary: string,
): ProposedTripDetails {
  return {
    summary,
    title: op.title !== undefined ? op.title : prev?.title,
    destination: op.destination !== undefined ? op.destination : prev?.destination,
    startDate: op.startDate !== undefined ? op.startDate : prev?.startDate,
    endDate: op.endDate !== undefined ? op.endDate : prev?.endDate,
    timeZone: op.timeZone !== undefined ? op.timeZone : prev?.timeZone,
    budget: op.budget !== undefined ? op.budget : prev?.budget,
  };
}

/**
 * Unified `/trips/new` split workspace (`CHAT-1`):
 * manual trip form + live AI-proposed itinerary preview on the left, docked AI Planner chat on the right,
 * and a top SegmentedControl switcher on tablet/phone (`<= 1060 px`).
 * Nothing is written to PostgreSQL until the owner clicks Create trip.
 */
export function NewTripWorkspace({ aiConfigured, recentCurrencies }: Props) {
  const router = useRouter();
  const toast = useToast();
  const formId = useId();
  const deviceZone = useClientValue(browserZone, "UTC");

  const [title, setTitle] = useState("");
  const [destination, setDestination] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [chosenZone, setChosenZone] = useState<string | null>(null);
  const [zoneTouched, setZoneTouched] = useState(false);
  const [place, setPlace] = useState<PlaceDTO | null>(null);
  const [budgetAmount, setBudgetAmount] = useState("");
  const [budgetCurrency, setBudgetCurrency] = useState(() => defaultCurrency(recentCurrencies));

  const [messages, setMessages] = useState<Array<{ role: "user" | "assistant"; content: string }>>([]);
  const [proposedDetails, setProposedDetails] = useState<ProposedTripDetails | null>(null);
  const [draftItems, setDraftItems] = useState<DraftItemEntry[]>([]);
  const [mobilePane, setMobilePane] = useState<MobilePane>("plan");

  const [errors, setErrors] = useState<FieldError[]>([]);
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const submittedRef = useRef(false);
  const keepEditingRef = useRef<HTMLButtonElement | null>(null);

  const timeZone = chosenZone ?? deviceZone;
  const hasDraft = Boolean(
    title.trim() ||
    destination.trim() ||
    startDate ||
    endDate ||
    budgetAmount.trim() ||
    zoneTouched ||
    proposedDetails ||
    draftItems.length > 0 ||
    messages.length > 0,
  );

  // Warn on tab close or reload if the owner has unsaved trip fields, draft stops, or chat messages.
  useEffect(() => {
    if (!hasDraft || submitting) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (submittedRef.current) return;
      e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasDraft, submitting]);

  useEffect(() => {
    if (confirmLeave) keepEditingRef.current?.focus();
  }, [confirmLeave]);

  const draftTrip: Partial<DraftTripState> = useMemo(() => {
    const trimmedBudget = budgetAmount.trim();
    return {
      ...(title.trim() ? { title: title.trim() } : {}),
      ...(destination.trim() ? { destination: destination.trim() } : {}),
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
      ...(timeZone ? { timeZone } : {}),
      ...(trimmedBudget ? { budget: { amount: trimmedBudget, currency: budgetCurrency } } : {}),
    };
  }, [title, destination, startDate, endDate, timeZone, budgetAmount, budgetCurrency]);

  const handleDraftProposal = useCallback(
    (summary: string, ops: ProposalOp[]) => {
      let detailOpsCount = 0;
      let addedCount = 0;

      for (const op of ops) {
        if (op.kind === "set_trip_details") {
          detailOpsCount += 1;
          setProposedDetails((prev) => mergeProposedDetails(prev, op, summary));
        } else if (op.kind === "add_item") {
          addedCount += 1;
          setDraftItems((prev) => {
            const idx = prev.findIndex((entry) => entry.opId === op.opId);
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = { opId: op.opId, item: op.item };
              return next;
            }
            if (prev.length >= MAX_INITIAL_ITEMS) return prev;
            return [...prev, { opId: op.opId, item: op.item }];
          });
        }
      }

      if (detailOpsCount > 0 || addedCount > 0) {
        const parts: string[] = [];
        if (detailOpsCount > 0) parts.push("trip details");
        if (addedCount > 0) parts.push(plural(addedCount, "event"));
        toast({ message: `AI proposed ${parts.join(" and ")} on the plan.`, quiet: true });
      }
    },
    [toast],
  );

  function applyProposedDetails() {
    if (!proposedDetails) return;
    if (proposedDetails.title !== undefined) setTitle(proposedDetails.title);
    if (proposedDetails.destination !== undefined) {
      setDestination(proposedDetails.destination);
      setPlace(null);
    }
    if (proposedDetails.startDate !== undefined) setStartDate(proposedDetails.startDate);
    if (proposedDetails.endDate !== undefined) setEndDate(proposedDetails.endDate);
    if (proposedDetails.timeZone !== undefined) {
      setChosenZone(proposedDetails.timeZone);
      setZoneTouched(true);
    }
    if (proposedDetails.budget !== undefined) {
      if (proposedDetails.budget === null) {
        setBudgetAmount("");
      } else {
        setBudgetAmount(proposedDetails.budget.amount);
        setBudgetCurrency(proposedDetails.budget.currency);
      }
    }
    setProposedDetails(null);
    setErrors([]);
    setFormMessage(null);
    toast({ message: "Applied AI trip details.", quiet: true });
  }

  const err = (path: string) => errors.find((e) => e.path === path || e.path.startsWith(`${path}.`))?.message;
  const aria = (id: string) => (err(id) ? { "aria-invalid": true as const, "aria-describedby": `ntw-${id}-err` } : {});

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setErrors([]);
    setFormMessage(null);

    const cleanedMessages = messages
      .map((m) => ({ role: m.role, content: m.content.trim().slice(0, MAX_CHAT_MESSAGE_CHARS) }))
      .filter((m) => m.content.length > 0)
      .slice(-MAX_INITIAL_MESSAGES);

    const payload = {
      title,
      destination,
      startDate,
      endDate,
      timeZone,
      budget: budgetAmount.trim() ? { amount: budgetAmount.trim(), currency: budgetCurrency } : null,
      ...(draftItems.length > 0 ? { initialItems: draftItems.slice(0, MAX_INITIAL_ITEMS).map((d) => d.item) } : {}),
      ...(cleanedMessages.length > 0 ? { initialMessages: cleanedMessages } : {}),
    };

    const parsed = createTripSchema.safeParse(payload);
    if (!parsed.success) {
      const fieldErrors = toFieldErrors(parsed.error);
      setErrors(fieldErrors);
      setFormMessage(
        proposedDetails
          ? "Check the highlighted fields above — or apply the AI proposed trip details first."
          : "Check the highlighted fields before creating the trip.",
      );
      setMobilePane("plan");
      const first = fieldErrors[0]?.path.split(".")[0];
      requestAnimationFrame(() => document.getElementById(first ? `ntw-${first}` : "ntw-form-error")?.focus());
      return;
    }

    setSubmitting(true);
    const res = await api<TripSummaryDTO>("POST", "/api/trips", payload);
    if (res.ok) {
      submittedRef.current = true;
      router.replace(aiConfigured ? `/trips/${res.data.id}?chat=1` : `/trips/${res.data.id}`);
      return;
    }

    setSubmitting(false);
    setErrors(res.fields);
    setFormMessage(res.message);
    setMobilePane("plan");
    const first = res.fields[0]?.path.split(".")[0];
    requestAnimationFrame(() => document.getElementById(first ? `ntw-${first}` : "ntw-form-error")?.focus());
  }

  function handleBackClick(e: React.MouseEvent<HTMLAnchorElement>) {
    if (!hasDraft || submitting) return;
    e.preventDefault();
    setConfirmLeave(true);
  }

  const handleJumpToPlan = useCallback(() => {
    setMobilePane("plan");
    requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>("[data-proposed-details], [data-proposed-itinerary]");
      if (!target) return;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    });
  }, []);

  const proposedBadgeCount = draftItems.length + (proposedDetails ? 1 : 0);

  return (
    <div className={styles.workspace} data-one-screen data-mobile-pane={mobilePane}>
      <div className={styles.mobileSwitchBar}>
        <SegmentedControl
          mode="radio"
          size="md"
          stretch="always"
          aria-label="New trip workspace view"
          value={mobilePane}
          onChange={setMobilePane}
          options={[
            {
              value: "plan",
              label: (
                <span className={styles.tabLabel}>
                  <span>Plan</span>
                  {proposedBadgeCount > 0 ? (
                    <span className={styles.tabBadge} aria-label={`${proposedBadgeCount} proposed`}>
                      {proposedBadgeCount}
                    </span>
                  ) : null}
                </span>
              ),
            },
            { value: "chat", label: "AI Chat" },
          ]}
        />
      </div>

      <main className={styles.planPane}>
        <div className={styles.planScroll}>
          <div className={styles.planInner}>
            <header className={styles.head}>
              <Link className={cx("mono", styles.back)} href="/" onClick={handleBackClick}>
                ← All trips
              </Link>
              <h1 tabIndex={-1} className={styles.title}>
                New trip
              </h1>
              <p className={styles.subtitle}>
                Fill in the details yourself or brainstorm with AI Planner on the right. Nothing is saved until you
                create the trip.
              </p>
            </header>

            {confirmLeave ? (
              <div className={styles.leaveNotice} role="region" aria-label="Unsaved trip draft">
                <p className={styles.leaveText}>
                  Leave without creating this trip? Your draft details, proposed stops, and chat will be discarded.
                </p>
                <div className="cluster">
                  <Button ref={keepEditingRef} variant="quiet" onClick={() => setConfirmLeave(false)}>
                    Keep editing
                  </Button>
                  <Button
                    variant="danger"
                    onClick={() => {
                      submittedRef.current = true;
                      router.push("/");
                    }}
                  >
                    Leave without creating
                  </Button>
                </div>
              </div>
            ) : null}

            {proposedDetails ? (
              <section className={styles.proposedDetails} aria-label="AI proposed trip details" data-proposed-details>
                <div className={styles.proposedDetailsHead}>
                  <div className="cluster">
                    <Tag tone="need">AI proposed details</Tag>
                    <strong className={styles.proposedDetailsSummary}>{proposedDetails.summary}</strong>
                  </div>
                </div>
                <dl className={styles.proposedGrid}>
                  {proposedDetails.title ? (
                    <div className={styles.proposedFact}>
                      <dt className="mono">Trip name</dt>
                      <dd>{proposedDetails.title}</dd>
                    </div>
                  ) : null}
                  {proposedDetails.destination ? (
                    <div className={styles.proposedFact}>
                      <dt className="mono">Destination</dt>
                      <dd>{proposedDetails.destination}</dd>
                    </div>
                  ) : null}
                  {proposedDetails.startDate || proposedDetails.endDate ? (
                    <div className={styles.proposedFact}>
                      <dt className="mono">Dates</dt>
                      <dd>
                        {proposedDetails.startDate && proposedDetails.endDate
                          ? dateRangeLabel({ startDate: proposedDetails.startDate, endDate: proposedDetails.endDate })
                          : (proposedDetails.startDate ?? proposedDetails.endDate)}
                      </dd>
                    </div>
                  ) : null}
                  {proposedDetails.timeZone ? (
                    <div className={styles.proposedFact}>
                      <dt className="mono">Time zone</dt>
                      <dd>{proposedDetails.timeZone}</dd>
                    </div>
                  ) : null}
                  {proposedDetails.budget !== undefined ? (
                    <div className={styles.proposedFact}>
                      <dt className="mono">Budget</dt>
                      <dd>
                        {proposedDetails.budget
                          ? formatMoney(proposedDetails.budget.amount, proposedDetails.budget.currency)
                          : "No budget"}
                      </dd>
                    </div>
                  ) : null}
                </dl>
                <div className="cluster">
                  <Button variant="fill" onClick={applyProposedDetails}>
                    Apply details
                  </Button>
                  <Button variant="quiet" className={styles.proposedDismiss} onClick={() => setProposedDetails(null)}>
                    Dismiss
                  </Button>
                </div>
              </section>
            ) : null}

            <Card className={styles.formCard}>
              <form id={formId} className={styles.form} onSubmit={handleSubmit} noValidate>
                <div className={styles.formHead}>
                  <Field
                    label="Trip name"
                    htmlFor="ntw-title"
                    className={styles.titleField}
                    error={err("title")}
                    errorId="ntw-title-err"
                  >
                    <input
                      id="ntw-title"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      maxLength={120}
                      placeholder="Kyoto in spring"
                      {...aria("title")}
                    />
                  </Field>

                  <Field
                    label="Main destination"
                    htmlFor="ntw-destination"
                    error={err("destination")}
                    errorId="ntw-destination-err"
                    hint="Pick a suggestion to pin the trip on the globe, or type any name for a multi-stop trip."
                    hintId="ntw-destination-hint"
                  >
                    <DestinationInput
                      id="ntw-destination"
                      value={destination}
                      onChange={(d) => {
                        setDestination(d);
                        if (place && d !== place.label) setPlace(null);
                      }}
                      onPick={(p) => {
                        setPlace(p);
                        const z = p.timeZones[0];
                        if (!zoneTouched && z) setChosenZone(z);
                      }}
                      invalid={!!err("destination")}
                      describedBy={err("destination") ? "ntw-destination-err" : "ntw-destination-hint"}
                    />
                  </Field>
                </div>

                <SectionFrame title="Dates">
                  <FieldGrid>
                    <Field
                      label="Start date"
                      htmlFor="ntw-startDate"
                      error={err("startDate")}
                      errorId="ntw-startDate-err"
                    >
                      <input
                        id="ntw-startDate"
                        type="date"
                        value={startDate}
                        onChange={(e) => {
                          const start = e.target.value;
                          setStartDate(start);
                          if (start && (!endDate || endDate < start)) setEndDate(start);
                        }}
                        {...aria("startDate")}
                      />
                    </Field>
                    <Field label="End date" htmlFor="ntw-endDate" error={err("endDate")} errorId="ntw-endDate-err">
                      <input
                        id="ntw-endDate"
                        type="date"
                        value={endDate}
                        min={startDate || undefined}
                        onChange={(e) => setEndDate(e.target.value)}
                        {...aria("endDate")}
                      />
                    </Field>
                  </FieldGrid>
                </SectionFrame>

                <SectionFrame title="Time zone">
                  <TimeZoneSelect
                    id="ntw-timeZone"
                    value={timeZone}
                    onChange={(z) => {
                      setChosenZone(z);
                      setZoneTouched(true);
                    }}
                    place={place}
                    currentZone={null}
                    fromPlace={!zoneTouched && place !== null}
                    error={err("timeZone")}
                    errorId="ntw-timeZone-err"
                  />
                </SectionFrame>

                <SectionFrame title="Budget">
                  <Field
                    label={
                      <>
                        Budget <span className="muted">optional</span>
                      </>
                    }
                    htmlFor="ntw-budget"
                    error={err("budget")}
                    errorId="ntw-budget-err"
                  >
                    <MoneyInput
                      amountId="ntw-budget"
                      currencyId="ntw-budgetCurrency"
                      amount={budgetAmount}
                      currency={budgetCurrency}
                      onAmount={setBudgetAmount}
                      onCurrency={setBudgetCurrency}
                      recent={recentCurrencies}
                      currencyLabel="Budget currency"
                      placeholder="3500"
                      invalid={!!err("budget")}
                      describedBy={err("budget") ? "ntw-budget-err" : undefined}
                    />
                  </Field>
                </SectionFrame>

                {formMessage ? <FormError id="ntw-form-error">{formMessage}</FormError> : null}
              </form>
            </Card>

            <ProposedItinerary
              items={draftItems}
              startDate={startDate}
              endDate={endDate}
              recentCurrencies={recentCurrencies}
              fallbackCurrency={budgetCurrency}
              onUpdate={(opId, edited) =>
                setDraftItems((prev) => prev.map((d) => (d.opId === opId ? { ...d, item: edited } : d)))
              }
              onRemove={(opId) => setDraftItems((prev) => prev.filter((d) => d.opId !== opId))}
              onClearAll={() => setDraftItems([])}
            />
          </div>
        </div>

        <footer className={styles.planFooter}>
          <p className={styles.footerSummary}>
            {draftItems.length > 0 && proposedDetails
              ? `Creates trip with ${plural(draftItems.length, "proposed event")} as AI drafts (apply proposed details above to use them).`
              : draftItems.length > 0
                ? `Creates trip with ${plural(draftItems.length, "proposed event")} as AI drafts.`
                : proposedDetails
                  ? "Apply the AI proposed trip details above or fill in the form to create your trip."
                  : "Creates an empty trip you can build manually or with AI Planner."}
          </p>
          <Button variant="fill" type="submit" form={formId} disabled={submitting}>
            {submitting ? "Creating…" : "Create trip"}
          </Button>
        </footer>
      </main>

      <aside className={styles.chatPane} aria-label="AI Planner">
        <AiChatPanel
          mode="draft"
          aiConfigured={aiConfigured}
          draftTrip={draftTrip}
          draftItems={draftItems}
          messages={messages}
          onMessagesChange={setMessages}
          onDraftProposal={handleDraftProposal}
          onJumpToPlan={handleJumpToPlan}
        />
      </aside>
    </div>
  );
}
