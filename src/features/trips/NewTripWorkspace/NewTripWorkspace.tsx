"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  MAX_CHAT_MESSAGE_CHARS,
  MAX_INITIAL_ITEMS,
  MAX_INITIAL_MESSAGES,
  type ActiveAiRunDTO,
  type AiMoney,
  type DraftTripState,
  type NewTripDraftStateDTO,
  type PersistedNewTripDraft,
  type ProposalOp,
  type SetTripDetailsOp,
} from "@/shared/ai-chat";
import type { FieldError, GmailBannerStatus, GmailConnectionState, PlaceDTO, TripSummaryDTO } from "@/shared/dto";
import { formatMoney, trimAmount } from "@/shared/money";
import { createTripSchema, toFieldErrors } from "@/shared/schemas";
import { daysBetween, isDate } from "@/shared/time";
import { Button } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { defaultCurrency } from "@/components/ui/CurrencyOptions/CurrencyOptions";
import { DestinationInput } from "@/components/ui/DestinationInput/DestinationInput";
import { SectionFrame } from "@/components/ui/EditSection/EditSection";
import { Field, FieldGrid, FormError } from "@/components/ui/Field/Field";
import { ResetIcon, SparkleIcon } from "@/components/ui/Icon/icons";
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
  initialGmailStatus?: GmailConnectionState;
  initialGmailBanner?: GmailBannerStatus | null;
  initialDraftState?: NewTripDraftStateDTO | null;
};

type MobilePane = "plan" | "chat";

type DetailField = "title" | "destination" | "startDate" | "endDate" | "timeZone" | "budget";

type AiFillBackup = {
  fields: DetailField[];
  title?: string;
  destination?: string;
  startDate?: string;
  endDate?: string;
  chosenZone?: string | null;
  budgetAmount?: string;
  budgetCurrency?: string;
};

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
  op: Partial<SetTripDetailsOp>,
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
 * Unified `/trips/new` split workspace (`CHAT-1`, `CHAT-10`):
 * manual trip form + live AI-proposed itinerary preview on the left, docked AI Planner chat on the right,
 * and a top SegmentedControl switcher on tablet/phone (`<= 1060 px`).
 * Draft edits and background AI runs persist per-owner in `user_trip_drafts` until Create trip or Start over.
 */
export function NewTripWorkspace({
  aiConfigured,
  recentCurrencies,
  initialGmailStatus = "disconnected",
  initialGmailBanner = null,
  initialDraftState = null,
}: Props) {
  const router = useRouter();
  const toast = useToast();
  const formId = useId();
  const deviceZone = useClientValue(browserZone, "UTC");
  const [gmailStatus, setGmailStatus] = useState<GmailConnectionState>(initialGmailStatus);

  const initDraft = initialDraftState?.draft ?? null;

  const handledGmailBannerRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialGmailBanner || handledGmailBannerRef.current === initialGmailBanner) return;
    handledGmailBannerRef.current = initialGmailBanner;
    if (initialGmailBanner === "connected") {
      toast({ message: "Gmail connected. Ready to scan bookings.", quiet: true });
    } else if (initialGmailBanner === "cancelled") {
      toast({ message: "Gmail connection was cancelled.", quiet: true });
    } else if (initialGmailBanner === "error") {
      toast({ message: "Couldn’t connect Gmail. Try again from Settings.", quiet: true });
    }
    const url = new URL(window.location.href);
    if (url.searchParams.has("gmail")) {
      url.searchParams.delete("gmail");
      router.replace(`${url.pathname}${url.search}${url.hash}`, { scroll: false });
    }
  }, [initialGmailBanner, router, toast]);

  const [title, setTitle] = useState(() => initDraft?.title ?? "");
  const [destination, setDestination] = useState(() => initDraft?.destination ?? "");
  const [startDate, setStartDate] = useState(() => initDraft?.startDate ?? "");
  const [endDate, setEndDate] = useState(() => initDraft?.endDate ?? "");
  const [chosenZone, setChosenZone] = useState<string | null>(() => initDraft?.chosenZone ?? null);
  const [zoneTouched, setZoneTouched] = useState(() => initDraft?.zoneTouched ?? false);
  const [place, setPlace] = useState<PlaceDTO | null>(() => initDraft?.place ?? null);
  const [budgetAmount, setBudgetAmount] = useState(() => initDraft?.budgetAmount ?? "");
  const [budgetCurrency, setBudgetCurrency] = useState(
    () => initDraft?.budgetCurrency || defaultCurrency(recentCurrencies),
  );

  const [messages, setMessages] = useState<Array<{ role: "user" | "assistant"; content: string }>>(
    () => initDraft?.messages ?? [],
  );
  const [proposedDetails, setProposedDetails] = useState<ProposedTripDetails | null>(
    () => initDraft?.proposedDetails ?? null,
  );
  const [aiFillBackup, setAiFillBackup] = useState<AiFillBackup | null>(null);
  const [draftItems, setDraftItems] = useState<DraftItemEntry[]>(
    () =>
      initDraft?.draftItems.map((d) => ({
        opId: d.clientId,
        item: d.item,
        ...(d.emailEvidence ? { emailEvidence: d.emailEvidence } : {}),
        ...(d.uploadEvidence ? { uploadEvidence: d.uploadEvidence } : {}),
      })) ?? [],
  );
  const [activeDraftRun, setActiveDraftRun] = useState<ActiveAiRunDTO | null>(
    () => initialDraftState?.activeRun ?? null,
  );
  const [mobilePane, setMobilePane] = useState<MobilePane>("plan");

  const [errors, setErrors] = useState<FieldError[]>([]);
  const [formMessage, setFormMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [dirtyLocal, setDirtyLocal] = useState(false);
  const [localEditSeq, setLocalEditSeq] = useState(0);
  const [touchedFields, setTouchedFields] = useState<DetailField[]>(() => initDraft?.touchedFields ?? []);

  const submittedRef = useRef(false);
  const dirtyLocalRef = useRef(false);
  const localEditSeqRef = useRef(0);
  const keepDraftBtnRef = useRef<HTMLButtonElement | null>(null);
  const resetBtnRef = useRef<HTMLButtonElement | null>(null);
  const touchedFieldsRef = useRef<Set<DetailField>>(new Set(initDraft?.touchedFields ?? []));

  const markLocalDirty = useCallback(() => {
    dirtyLocalRef.current = true;
    localEditSeqRef.current += 1;
    setDirtyLocal(true);
    setLocalEditSeq(localEditSeqRef.current);
  }, []);

  const timeZone = chosenZone ?? deviceZone;
  const formStateRef = useRef({
    title,
    destination,
    startDate,
    endDate,
    chosenZone,
    timeZone,
    zoneTouched,
    budgetAmount,
    budgetCurrency,
  });
  useEffect(() => {
    formStateRef.current = {
      title,
      destination,
      startDate,
      endDate,
      chosenZone,
      timeZone,
      zoneTouched,
      budgetAmount,
      budgetCurrency,
    };
  });

  const markTouched = useCallback((field: DetailField) => {
    if (!touchedFieldsRef.current.has(field)) {
      touchedFieldsRef.current.add(field);
      setTouchedFields((prev) => (prev.includes(field) ? prev : [...prev, field]));
    }
  }, []);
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

  const currentPersistedDraft = useMemo<PersistedNewTripDraft>(
    () => ({
      title,
      destination,
      startDate,
      endDate,
      chosenZone,
      zoneTouched,
      place,
      budgetAmount,
      budgetCurrency,
      touchedFields,
      proposedDetails,
      draftItems: draftItems.slice(0, MAX_INITIAL_ITEMS).map((d) => ({
        clientId: d.opId,
        item: d.item,
        ...(d.emailEvidence ? { emailEvidence: d.emailEvidence } : {}),
        ...(d.uploadEvidence ? { uploadEvidence: d.uploadEvidence } : {}),
      })),
      messages: messages
        .map((m) => ({ role: m.role, content: m.content.trim().slice(0, MAX_CHAT_MESSAGE_CHARS) }))
        .filter((m) => m.content.length > 0)
        .slice(-MAX_INITIAL_MESSAGES),
    }),
    [
      title,
      destination,
      startDate,
      endDate,
      chosenZone,
      zoneTouched,
      place,
      budgetAmount,
      budgetCurrency,
      touchedFields,
      proposedDetails,
      draftItems,
      messages,
    ],
  );

  // Debounced auto-save of manual edits to `PUT /api/ai/draft` (`500 ms`).
  // Server `saveNewTripDraftState` merges form edits safely with any in-flight `draft_ai_runs` messages/items.
  useEffect(() => {
    if (localEditSeq === 0 || !hasDraft || submitting || submittedRef.current) return;
    const seq = localEditSeq;
    const timer = window.setTimeout(() => {
      void api<NewTripDraftStateDTO>("PUT", "/api/ai/draft", currentPersistedDraft).then((res) => {
        if (res.ok && localEditSeqRef.current === seq) {
          dirtyLocalRef.current = false;
          setDirtyLocal(false);
        }
      });
    }, 500);
    return () => window.clearTimeout(timer);
  }, [localEditSeq, hasDraft, submitting, currentPersistedDraft]);

  // Warn on tab close/reload only while local edits are still waiting to flush to `PUT /api/ai/draft`.
  useEffect(() => {
    if (!dirtyLocal || submitting) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (submittedRef.current || !dirtyLocalRef.current) return;
      e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirtyLocal, submitting]);

  useEffect(() => {
    if (confirmReset) keepDraftBtnRef.current?.focus();
  }, [confirmReset]);

  const handleSyncDraftFromServer = useCallback(
    (state: NewTripDraftStateDTO) => {
      setActiveDraftRun(state.activeRun);
      if (!state.draft) return;
      const d = state.draft;
      // Preserve unsaved local edits if the user typed while a background run sync completed.
      if (!dirtyLocalRef.current) {
        setTitle(d.title);
        setDestination(d.destination);
        setStartDate(d.startDate);
        setEndDate(d.endDate);
        setChosenZone(d.chosenZone);
        setZoneTouched(d.zoneTouched);
        setPlace(d.place ?? null);
        setBudgetAmount(d.budgetAmount);
        setBudgetCurrency(d.budgetCurrency || defaultCurrency(recentCurrencies));
        touchedFieldsRef.current = new Set(d.touchedFields);
        setTouchedFields(d.touchedFields);
        setProposedDetails(d.proposedDetails);
        setDraftItems(
          d.draftItems.map((entry) => ({
            opId: entry.clientId,
            item: entry.item,
            ...(entry.emailEvidence ? { emailEvidence: entry.emailEvidence } : {}),
            ...(entry.uploadEvidence ? { uploadEvidence: entry.uploadEvidence } : {}),
          })),
        );
        dirtyLocalRef.current = false;
        setDirtyLocal(false);
      }
      setMessages(d.messages);
    },
    [recentCurrencies],
  );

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
      let autoFilledCount = 0;
      let conflictingDetailsCount = 0;
      let addedCount = 0;

      for (const op of ops) {
        if (op.kind === "set_trip_details") {
          const cur = formStateRef.current;
          const touched = touchedFieldsRef.current;
          const conflicts: Partial<SetTripDetailsOp> = {};
          const backupPatch: Partial<AiFillBackup> = {};
          const newlyFilled: DetailField[] = [];

          if (op.title !== undefined) {
            if (!touched.has("title") || !cur.title.trim()) {
              backupPatch.title = cur.title;
              newlyFilled.push("title");
              setTitle(op.title);
            } else if (cur.title.trim() !== op.title) {
              conflicts.title = op.title;
            }
          }
          if (op.destination !== undefined) {
            if (!touched.has("destination") || !cur.destination.trim()) {
              backupPatch.destination = cur.destination;
              newlyFilled.push("destination");
              setDestination(op.destination);
              setPlace(null);
            } else if (cur.destination.trim() !== op.destination) {
              conflicts.destination = op.destination;
            }
          }
          if (op.startDate !== undefined) {
            if (!touched.has("startDate") || !cur.startDate) {
              backupPatch.startDate = cur.startDate;
              newlyFilled.push("startDate");
              setStartDate(op.startDate);
            } else if (cur.startDate !== op.startDate) {
              conflicts.startDate = op.startDate;
            }
          }
          if (op.endDate !== undefined) {
            if (!touched.has("endDate") || !cur.endDate) {
              backupPatch.endDate = cur.endDate;
              newlyFilled.push("endDate");
              setEndDate(op.endDate);
            } else if (cur.endDate !== op.endDate) {
              conflicts.endDate = op.endDate;
            }
          }
          if (op.timeZone !== undefined) {
            if (!touched.has("timeZone") && !cur.zoneTouched) {
              backupPatch.chosenZone = cur.chosenZone;
              newlyFilled.push("timeZone");
              setChosenZone(op.timeZone);
            } else if (cur.timeZone !== op.timeZone) {
              conflicts.timeZone = op.timeZone;
            }
          }
          if (op.budget !== undefined) {
            if (!touched.has("budget") || !cur.budgetAmount.trim()) {
              backupPatch.budgetAmount = cur.budgetAmount;
              backupPatch.budgetCurrency = cur.budgetCurrency;
              newlyFilled.push("budget");
              if (op.budget === null) {
                setBudgetAmount("");
              } else {
                setBudgetAmount(trimAmount(op.budget.amount));
                setBudgetCurrency(op.budget.currency);
              }
            } else {
              const curKey = cur.budgetAmount.trim() ? `${trimAmount(cur.budgetAmount)}:${cur.budgetCurrency}` : "";
              const nextKey = op.budget ? `${trimAmount(op.budget.amount)}:${op.budget.currency}` : "";
              if (curKey !== nextKey) conflicts.budget = op.budget;
            }
          }

          if (newlyFilled.length > 0) {
            autoFilledCount += 1;
            setErrors([]);
            setFormMessage(null);
            setAiFillBackup((prev) => ({
              fields: [...new Set([...(prev?.fields ?? []), ...newlyFilled])],
              title: prev?.title !== undefined ? prev.title : backupPatch.title,
              destination: prev?.destination !== undefined ? prev.destination : backupPatch.destination,
              startDate: prev?.startDate !== undefined ? prev.startDate : backupPatch.startDate,
              endDate: prev?.endDate !== undefined ? prev.endDate : backupPatch.endDate,
              chosenZone: prev?.chosenZone !== undefined ? prev.chosenZone : backupPatch.chosenZone,
              budgetAmount: prev?.budgetAmount !== undefined ? prev.budgetAmount : backupPatch.budgetAmount,
              budgetCurrency: prev?.budgetCurrency !== undefined ? prev.budgetCurrency : backupPatch.budgetCurrency,
            }));
          }

          if (Object.keys(conflicts).length > 0) {
            conflictingDetailsCount += 1;
            setProposedDetails((prev) => mergeProposedDetails(prev, conflicts, summary));
          }
        } else if (op.kind === "add_item") {
          addedCount += 1;
          setDraftItems((prev) => {
            const nextEntry: DraftItemEntry = {
              opId: op.opId,
              item: op.item,
              ...(op.emailEvidence ? { emailEvidence: op.emailEvidence } : {}),
              ...(op.uploadEvidence ? { uploadEvidence: op.uploadEvidence } : {}),
            };
            const idx = prev.findIndex((entry) => entry.opId === op.opId);
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = nextEntry;
              return next;
            }
            if (prev.length >= MAX_INITIAL_ITEMS) return prev;
            return [...prev, nextEntry];
          });
        }
      }

      if (autoFilledCount > 0 || conflictingDetailsCount > 0 || addedCount > 0) {
        const parts: string[] = [];
        if (autoFilledCount > 0) parts.push("filled trip details");
        else if (conflictingDetailsCount > 0) parts.push("proposed trip updates");
        if (addedCount > 0) parts.push(`staged ${plural(addedCount, "event")}`);
        toast({ message: `AI ${parts.join(" and ")} on the plan.`, quiet: true });
      }
    },
    [toast],
  );

  function undoAiFill() {
    if (!aiFillBackup) return;
    if (aiFillBackup.fields.includes("title") && !touchedFieldsRef.current.has("title")) {
      setTitle(aiFillBackup.title ?? "");
    }
    if (aiFillBackup.fields.includes("destination") && !touchedFieldsRef.current.has("destination")) {
      setDestination(aiFillBackup.destination ?? "");
      setPlace(null);
    }
    if (aiFillBackup.fields.includes("startDate") && !touchedFieldsRef.current.has("startDate")) {
      setStartDate(aiFillBackup.startDate ?? "");
    }
    if (aiFillBackup.fields.includes("endDate") && !touchedFieldsRef.current.has("endDate")) {
      setEndDate(aiFillBackup.endDate ?? "");
    }
    if (aiFillBackup.fields.includes("timeZone") && !touchedFieldsRef.current.has("timeZone")) {
      setChosenZone(aiFillBackup.chosenZone ?? null);
    }
    if (aiFillBackup.fields.includes("budget") && !touchedFieldsRef.current.has("budget")) {
      setBudgetAmount(aiFillBackup.budgetAmount ?? "");
      if (aiFillBackup.budgetCurrency) setBudgetCurrency(aiFillBackup.budgetCurrency);
    }
    setAiFillBackup(null);
    markLocalDirty();
    toast({ message: "Reverted AI-filled trip details.", quiet: true });
  }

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
    markLocalDirty();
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
      clearSavedDraft: true,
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

  async function handleBackClick(e: React.MouseEvent<HTMLAnchorElement>) {
    if (submitting || !dirtyLocalRef.current || !hasDraft) return;
    e.preventDefault();
    await api<NewTripDraftStateDTO>("PUT", "/api/ai/draft", currentPersistedDraft);
    dirtyLocalRef.current = false;
    setDirtyLocal(false);
    router.push("/");
  }

  async function handleConfirmReset() {
    if (resetting || submitting) return;
    setResetting(true);
    const res = await api<void>("DELETE", "/api/ai/draft");
    setResetting(false);
    if (!res.ok) {
      toast({ message: res.message });
      return;
    }
    setConfirmReset(false);
    setTitle("");
    setDestination("");
    setStartDate("");
    setEndDate("");
    setChosenZone(null);
    setZoneTouched(false);
    setPlace(null);
    setBudgetAmount("");
    setBudgetCurrency(defaultCurrency(recentCurrencies));
    touchedFieldsRef.current = new Set();
    setTouchedFields([]);
    setProposedDetails(null);
    setAiFillBackup(null);
    setDraftItems([]);
    setMessages([]);
    setActiveDraftRun(null);
    setErrors([]);
    setFormMessage(null);
    dirtyLocalRef.current = false;
    localEditSeqRef.current = 0;
    setDirtyLocal(false);
    setLocalEditSeq(0);
    toast({ message: "Cleared new trip draft.", quiet: true });
    requestAnimationFrame(() => document.getElementById("ntw-title")?.focus());
  }

  const handleJumpToPlan = useCallback(() => {
    setMobilePane("plan");
    requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(
        "[data-proposed-details], [data-proposed-itinerary], [data-live-trip-preview]",
      );
      if (!target) return;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      target.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
    });
  }, []);

  const proposedBadgeCount = draftItems.length + (proposedDetails ? 1 : 0);
  const isFormReady = Boolean(title.trim() && destination.trim() && startDate && endDate && timeZone);
  const validDatePair = isDate(startDate) && isDate(endDate) && endDate >= startDate;
  const previewDayCount = validDatePair ? daysBetween(startDate, endDate) + 1 : null;
  const previewBudgetText = budgetAmount.trim()
    ? (() => {
        try {
          return formatMoney(budgetAmount.trim(), budgetCurrency);
        } catch {
          return `${budgetAmount.trim()} ${budgetCurrency}`;
        }
      })()
    : null;

  return (
    <div className={styles.workspace} data-one-screen data-new-trip-workspace data-mobile-pane={mobilePane}>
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
            {
              value: "chat",
              label: (
                <span className={styles.tabLabel}>
                  <span>AI Chat</span>
                  {activeDraftRun ? <span className={styles.tabRunningDot} aria-label="AI running" /> : null}
                </span>
              ),
            },
          ]}
        />
      </div>

      <main className={styles.planPane}>
        <div className={styles.planScroll}>
          <div className={styles.planInner}>
            <header className={styles.head}>
              <div className={styles.headTop}>
                <Link className={cx("mono", styles.back)} href="/" onClick={(e) => void handleBackClick(e)}>
                  ← All trips
                </Link>
                {hasDraft || activeDraftRun ? (
                  <Button
                    ref={resetBtnRef}
                    variant="quiet"
                    className={styles.resetBtn}
                    disabled={submitting || resetting}
                    aria-expanded={confirmReset}
                    onClick={() => setConfirmReset((v) => !v)}
                    data-new-trip-reset
                  >
                    <ResetIcon /> Start over
                  </Button>
                ) : null}
              </div>
              <div className={styles.titleRow}>
                <h1 tabIndex={-1} className={styles.title}>
                  New trip
                </h1>
                {activeDraftRun ? (
                  <span className={styles.runningPill} role="status" data-draft-ai-running>
                    <span className={styles.runningDot} aria-hidden="true" />
                    <span>Running</span>
                  </span>
                ) : null}
              </div>
              <p className={styles.subtitle}>
                Fill in the details yourself or brainstorm with AI Planner on the right. Your draft saves automatically
                until you create the trip.
              </p>
            </header>

            {confirmReset ? (
              <div
                className={styles.leaveNotice}
                role="region"
                aria-label="Reset new trip draft"
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setConfirmReset(false);
                    requestAnimationFrame(() => resetBtnRef.current?.focus());
                  }
                }}
              >
                <p className={styles.leaveText}>Clear this draft and start fresh?</p>
                <div className="cluster">
                  <Button
                    ref={keepDraftBtnRef}
                    variant="quiet"
                    disabled={resetting}
                    onClick={() => {
                      setConfirmReset(false);
                      requestAnimationFrame(() => resetBtnRef.current?.focus());
                    }}
                  >
                    Keep draft
                  </Button>
                  <Button variant="danger" disabled={resetting} onClick={() => void handleConfirmReset()}>
                    {resetting ? "Clearing…" : "Start over"}
                  </Button>
                </div>
              </div>
            ) : null}

            <section className={styles.livePreview} aria-label="Live trip preview" data-live-trip-preview>
              <div className={styles.previewTop}>
                <div className={styles.previewIdentity}>
                  <p className={cx("mono", styles.previewEyebrow)}>Live trip preview</p>
                  <h2 className={cx(styles.previewTitle, !title.trim() && styles.previewMuted)}>
                    {title.trim() || "Untitled trip"}
                  </h2>
                  <p className={cx(styles.previewDest, !destination.trim() && styles.previewMuted)}>
                    {destination.trim() || "Destination not set yet"}
                  </p>
                </div>
                {aiFillBackup ? (
                  <div className={styles.aiFillBadgeRow}>
                    <span className={styles.aiFillTag}>
                      <SparkleIcon /> Filled by AI
                    </span>
                    <Button variant="quiet" className={styles.previewQuietBtn} onClick={undoAiFill} data-undo-ai-fill>
                      <ResetIcon /> Undo AI fill
                    </Button>
                  </div>
                ) : null}
              </div>

              <dl className={styles.previewMeta}>
                <div className={styles.previewFact}>
                  <dt className="mono">Dates</dt>
                  <dd className={cx(!validDatePair && styles.previewMuted)}>
                    {validDatePair
                      ? `${dateRangeLabel({ startDate, endDate })} · ${plural(previewDayCount!, "day")}`
                      : "Not set"}
                  </dd>
                </div>
                <div className={styles.previewFact}>
                  <dt className="mono">Time zone</dt>
                  <dd>{timeZone}</dd>
                </div>
                <div className={styles.previewFact}>
                  <dt className="mono">Budget</dt>
                  <dd className={cx(!previewBudgetText && styles.previewMuted)}>{previewBudgetText ?? "Optional"}</dd>
                </div>
                <div className={styles.previewFact}>
                  <dt className="mono">Itinerary</dt>
                  <dd>
                    {draftItems.length > 0 ? (
                      <Tag tone="need">{plural(draftItems.length, "proposed event")}</Tag>
                    ) : (
                      <span className={styles.previewMuted}>Empty starter</span>
                    )}
                  </dd>
                </div>
              </dl>
            </section>

            {proposedDetails ? (
              <section className={styles.proposedDetails} aria-label="AI proposed update" data-proposed-details>
                <div className={styles.proposedDetailsHead}>
                  <div className="cluster">
                    <Tag tone="need">AI proposed update</Tag>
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
                  <Button
                    variant="quiet"
                    className={styles.proposedDismiss}
                    onClick={() => {
                      setProposedDetails(null);
                      markLocalDirty();
                    }}
                  >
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
                      onChange={(e) => {
                        markTouched("title");
                        setTitle(e.target.value);
                        markLocalDirty();
                      }}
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
                        markTouched("destination");
                        setDestination(d);
                        if (place && d !== place.label) setPlace(null);
                        markLocalDirty();
                      }}
                      onPick={(p) => {
                        markTouched("destination");
                        setPlace(p);
                        const z = p.timeZones[0];
                        if (!zoneTouched && z) setChosenZone(z);
                        markLocalDirty();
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
                          markTouched("startDate");
                          setStartDate(start);
                          if (start && (!endDate || endDate < start)) {
                            setEndDate(start);
                          }
                          markLocalDirty();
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
                        onChange={(e) => {
                          markTouched("endDate");
                          setEndDate(e.target.value);
                          markLocalDirty();
                        }}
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
                      markTouched("timeZone");
                      setChosenZone(z);
                      setZoneTouched(true);
                      markLocalDirty();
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
                      onAmount={(v) => {
                        markTouched("budget");
                        setBudgetAmount(v);
                        markLocalDirty();
                      }}
                      onCurrency={(c) => {
                        markTouched("budget");
                        setBudgetCurrency(c);
                        markLocalDirty();
                      }}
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
              onUpdate={(opId, edited) => {
                setDraftItems((prev) => prev.map((d) => (d.opId === opId ? { ...d, item: edited } : d)));
                markLocalDirty();
              }}
              onRemove={(opId) => {
                setDraftItems((prev) => prev.filter((d) => d.opId !== opId));
                markLocalDirty();
              }}
              onClearAll={() => {
                setDraftItems([]);
                markLocalDirty();
              }}
            />
          </div>
        </div>

        <footer className={styles.planFooter}>
          <p className={styles.footerSummary}>
            {!isFormReady
              ? "Add trip name, destination, and dates — or ask AI Planner to fill them in."
              : draftItems.length > 0
                ? `Ready to create with ${plural(draftItems.length, "proposed event")} as AI drafts.`
                : "Ready to create an empty trip you can build manually or with AI Planner."}
          </p>
          <Button variant="fill" type="submit" form={formId} disabled={submitting || !isFormReady} data-create-trip>
            {submitting ? "Creating…" : "Create trip"}
          </Button>
        </footer>
      </main>

      <aside className={styles.chatPane} aria-label="AI Planner">
        <AiChatPanel
          mode="draft"
          aiConfigured={aiConfigured}
          gmailStatus={gmailStatus}
          onGmailExpired={() => setGmailStatus("expired")}
          draftTrip={draftTrip}
          draftItems={draftItems}
          draftSnapshot={currentPersistedDraft}
          messages={messages}
          onMessagesChange={setMessages}
          onDraftProposal={handleDraftProposal}
          activeRun={activeDraftRun}
          onActiveRunChange={setActiveDraftRun}
          onSyncDraftFromServer={handleSyncDraftFromServer}
          onJumpToPlan={handleJumpToPlan}
        />
      </aside>
    </div>
  );
}
