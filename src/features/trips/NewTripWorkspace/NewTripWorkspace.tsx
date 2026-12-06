"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  applyProposalOpsToDraftState,
  MAX_CHAT_MESSAGE_CHARS,
  MAX_INITIAL_ITEMS,
  MAX_INITIAL_MESSAGES,
  type ActiveAiRunDTO,
  type AiMoney,
  type AiProposedItem,
  type DraftProposalOp,
  type DraftTripState,
  type NewTripDraftStateDTO,
  type PersistedNewTripDraft,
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
import { focusById, focusSoon, scrollBehavior } from "@/lib/dom";
import { fieldAria, fieldError, focusFirstFieldError } from "@/lib/form-errors";
import { dateRangeLabel, fmtDay, plural } from "@/lib/format";
import { useGmailBannerToast } from "@/lib/use-action";
import { proposedItemDate, proposedItemTime } from "../TripPage/proposal-view";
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
type TextDetail = "title" | "destination" | "startDate" | "endDate";
type FormFields = {
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  chosenZone: string | null;
  zoneTouched: boolean;
  place: PlaceDTO | null;
  budgetAmount: string;
  budgetCurrency: string;
};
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

const TEXT_DETAIL_KEYS: readonly TextDetail[] = ["title", "destination", "startDate", "endDate"];
const EMPTY_FORM = (curr: string): FormFields => ({
  title: "",
  destination: "",
  startDate: "",
  endDate: "",
  chosenZone: null,
  zoneTouched: false,
  place: null,
  budgetAmount: "",
  budgetCurrency: curr,
});
const formFromDraft = (d: PersistedNewTripDraft | null, defaultCurr: string): FormFields =>
  d
    ? {
        title: d.title,
        destination: d.destination,
        startDate: d.startDate,
        endDate: d.endDate,
        chosenZone: d.chosenZone,
        zoneTouched: d.zoneTouched,
        place: d.place ?? null,
        budgetAmount: d.budgetAmount,
        budgetCurrency: d.budgetCurrency || defaultCurr,
      }
    : EMPTY_FORM(defaultCurr);

const toDraftEntries = (d: PersistedNewTripDraft | null): DraftItemEntry[] =>
  d?.draftItems.map((x) => ({
    opId: x.clientId,
    item: x.item,
    ...(x.emailEvidence ? { emailEvidence: x.emailEvidence } : {}),
    ...(x.uploadEvidence ? { uploadEvidence: x.uploadEvidence } : {}),
  })) ?? [];

const cleanMsgs = (ms: Array<{ role: "user" | "assistant"; content: string }>) =>
  ms
    .map((m) => ({ role: m.role, content: m.content.trim().slice(0, MAX_CHAT_MESSAGE_CHARS) }))
    .filter((m) => m.content.length > 0)
    .slice(-MAX_INITIAL_MESSAGES);

function mergeDetails(
  prev: ProposedTripDetails | null,
  op: Partial<SetTripDetailsOp>,
  summary: string,
): ProposedTripDetails {
  return {
    summary,
    title: op.title ?? prev?.title,
    destination: op.destination ?? prev?.destination,
    startDate: op.startDate ?? prev?.startDate,
    endDate: op.endDate ?? prev?.endDate,
    timeZone: op.timeZone ?? prev?.timeZone,
    budget: op.budget !== undefined ? op.budget : prev?.budget,
  };
}

function patchFormDetails(
  prev: FormFields,
  patch: Partial<
    Record<TextDetail, string> & { timeZone?: string | null; budgetAmount?: string; budgetCurrency?: string }
  >,
  touchZone = false,
): FormFields {
  const next = { ...prev };
  for (const k of TEXT_DETAIL_KEYS) {
    if (patch[k] !== undefined) {
      next[k] = patch[k]!;
      if (k === "destination") next.place = null;
    }
  }
  if (patch.timeZone !== undefined) {
    next.chosenZone = patch.timeZone;
    if (touchZone) next.zoneTouched = true;
  }
  if (patch.budgetAmount !== undefined) next.budgetAmount = patch.budgetAmount;
  if (patch.budgetCurrency !== undefined) next.budgetCurrency = patch.budgetCurrency;
  return next;
}

/** Unified `/trips/new` split workspace (`CHAT-1`, `CHAT-10`): form + live preview + docked AI Planner. */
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
  const defaultCurr = defaultCurrency(recentCurrencies);
  const initDraft = initialDraftState?.draft ?? null;

  const [gmailStatus, setGmailStatus] = useState<GmailConnectionState>(initialGmailStatus);
  useGmailBannerToast(initialGmailBanner, toast);

  const [form, setForm] = useState<FormFields>(() => formFromDraft(initDraft, defaultCurr));
  const [messages, setMessages] = useState(() => initDraft?.messages ?? []);
  const [proposedDetails, setProposedDetails] = useState<ProposedTripDetails | null>(
    () => initDraft?.proposedDetails ?? null,
  );
  const [deselectedDetailFields, setDeselectedDetailFields] = useState<DetailField[]>([]);
  const [draftPrefill, setDraftPrefill] = useState<{ id: number; text: string } | null>(null);
  const [aiFillBackup, setAiFillBackup] = useState<AiFillBackup | null>(null);
  const [draftItems, setDraftItems] = useState<DraftItemEntry[]>(() => toDraftEntries(initDraft));
  const draftItemsRef = useRef(draftItems);
  useEffect(() => {
    draftItemsRef.current = draftItems;
  }, [draftItems]);
  const draftAskSeqRef = useRef(0);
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
  const touchedRef = useRef<Set<DetailField>>(new Set(initDraft?.touchedFields ?? []));

  const timeZone = form.chosenZone ?? deviceZone;
  const formRef = useRef({ ...form, timeZone });
  useEffect(() => {
    formRef.current = { ...form, timeZone };
  });

  const markLocalDirty = useCallback(() => {
    dirtyLocalRef.current = true;
    localEditSeqRef.current += 1;
    setDirtyLocal(true);
    setLocalEditSeq(localEditSeqRef.current);
  }, []);

  const clearFeedback = () => {
    setErrors([]);
    setFormMessage(null);
  };
  const closeReset = () => {
    setConfirmReset(false);
    focusSoon(() => resetBtnRef.current);
  };
  const updateField = (field: DetailField | null, patch: Partial<FormFields>) => {
    if (field && !touchedRef.current.has(field)) {
      touchedRef.current.add(field);
      setTouchedFields((prev) => (prev.includes(field) ? prev : [...prev, field]));
    }
    setForm((prev) => ({ ...prev, ...patch }));
    markLocalDirty();
  };

  const hasDraft = Boolean(
    form.title.trim() ||
    form.destination.trim() ||
    form.startDate ||
    form.endDate ||
    form.budgetAmount.trim() ||
    form.zoneTouched ||
    proposedDetails ||
    draftItems.length > 0 ||
    messages.length > 0,
  );

  const currentPersistedDraft = useMemo<PersistedNewTripDraft>(
    () => ({
      ...form,
      touchedFields,
      proposedDetails,
      draftItems: draftItems.slice(0, MAX_INITIAL_ITEMS).map((d) => ({
        clientId: d.opId,
        item: d.item,
        ...(d.emailEvidence ? { emailEvidence: d.emailEvidence } : {}),
        ...(d.uploadEvidence ? { uploadEvidence: d.uploadEvidence } : {}),
      })),
      messages: cleanMsgs(messages),
    }),
    [form, touchedFields, proposedDetails, draftItems, messages],
  );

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

  useEffect(() => {
    if (!dirtyLocal || submitting) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!submittedRef.current && dirtyLocalRef.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, [dirtyLocal, submitting]);

  useEffect(() => {
    if (confirmReset) keepDraftBtnRef.current?.focus();
  }, [confirmReset]);

  const handleSyncDraftFromServer = useCallback(
    (state: NewTripDraftStateDTO) => {
      setActiveDraftRun(state.activeRun);
      if (!state.draft) return;
      const d = state.draft;
      if (!dirtyLocalRef.current) {
        setForm(formFromDraft(d, defaultCurr));
        touchedRef.current = new Set(d.touchedFields);
        setTouchedFields(d.touchedFields);
        setProposedDetails(d.proposedDetails);
        setDeselectedDetailFields([]);
        setDraftItems(toDraftEntries(d));
        dirtyLocalRef.current = false;
        setDirtyLocal(false);
      }
      setMessages(d.messages);
    },
    [defaultCurr],
  );

  const draftTrip: Partial<DraftTripState> = useMemo(() => {
    const budget = form.budgetAmount.trim();
    return {
      ...(form.title.trim() ? { title: form.title.trim() } : {}),
      ...(form.destination.trim() ? { destination: form.destination.trim() } : {}),
      ...(form.startDate ? { startDate: form.startDate } : {}),
      ...(form.endDate ? { endDate: form.endDate } : {}),
      ...(timeZone ? { timeZone } : {}),
      ...(budget ? { budget: { amount: budget, currency: form.budgetCurrency } } : {}),
    };
  }, [form, timeZone]);

  const handleDraftProposal = useCallback(
    (summary: string, ops: DraftProposalOp[]) => {
      let [autoFilled, conflictsCount, addedCount, editedCount, deletedCount] = [0, 0, 0, 0, 0];
      const itemOps: DraftProposalOp[] = [];
      for (const op of ops) {
        if (op.kind === "set_trip_details") {
          const [cur, touched] = [formRef.current, touchedRef.current];
          const [conflicts, backup, patch, filled]: [
            Partial<SetTripDetailsOp>,
            Partial<AiFillBackup>,
            Partial<FormFields>,
            DetailField[],
          ] = [{}, {}, {}, []];
          for (const k of TEXT_DETAIL_KEYS) {
            const val = op[k];
            if (val === undefined) continue;
            if (!touched.has(k) || !cur[k].trim()) {
              backup[k] = cur[k];
              filled.push(k);
              patch[k] = val;
              if (k === "destination") patch.place = null;
            } else if (cur[k].trim() !== val) conflicts[k] = val;
          }
          if (op.timeZone !== undefined) {
            if (!touched.has("timeZone") && !cur.zoneTouched) {
              backup.chosenZone = cur.chosenZone;
              filled.push("timeZone");
              patch.chosenZone = op.timeZone;
            } else if (cur.timeZone !== op.timeZone) conflicts.timeZone = op.timeZone;
          }
          if (op.budget !== undefined) {
            if (!touched.has("budget") || !cur.budgetAmount.trim()) {
              backup.budgetAmount = cur.budgetAmount;
              backup.budgetCurrency = cur.budgetCurrency;
              filled.push("budget");
              patch.budgetAmount = op.budget ? trimAmount(op.budget.amount) : "";
              if (op.budget) patch.budgetCurrency = op.budget.currency;
            } else {
              const curK = cur.budgetAmount.trim() ? `${trimAmount(cur.budgetAmount)}:${cur.budgetCurrency}` : "";
              const nextK = op.budget ? `${trimAmount(op.budget.amount)}:${op.budget.currency}` : "";
              if (curK !== nextK) conflicts.budget = op.budget;
            }
          }
          if (filled.length > 0) {
            autoFilled += 1;
            setForm((prev) => ({ ...prev, ...patch }));
            clearFeedback();
            setAiFillBackup((prev) => ({
              fields: [...new Set([...(prev?.fields ?? []), ...filled])],
              title: prev?.title ?? backup.title,
              destination: prev?.destination ?? backup.destination,
              startDate: prev?.startDate ?? backup.startDate,
              endDate: prev?.endDate ?? backup.endDate,
              chosenZone: prev?.chosenZone !== undefined ? prev.chosenZone : backup.chosenZone,
              budgetAmount: prev?.budgetAmount ?? backup.budgetAmount,
              budgetCurrency: prev?.budgetCurrency ?? backup.budgetCurrency,
            }));
          }
          if (Object.keys(conflicts).length > 0) {
            conflictsCount += 1;
            setProposedDetails((prev) => mergeDetails(prev, conflicts, summary));
            setDeselectedDetailFields([]);
          }
        } else {
          itemOps.push(op);
          if (op.kind === "add_item") addedCount += 1;
          else if (op.kind === "update_item") editedCount += 1;
          else if (op.kind === "delete_item") deletedCount += 1;
        }
      }

      const prevEntries = draftItemsRef.current;
      if (itemOps.length > 0) {
        const evidenceById = new Map<
          string,
          { emailEvidence?: DraftItemEntry["emailEvidence"]; uploadEvidence?: DraftItemEntry["uploadEvidence"] }
        >();
        for (const entry of prevEntries) {
          if (entry.emailEvidence || entry.uploadEvidence) {
            evidenceById.set(entry.opId, {
              ...(entry.emailEvidence ? { emailEvidence: entry.emailEvidence } : {}),
              ...(entry.uploadEvidence ? { uploadEvidence: entry.uploadEvidence } : {}),
            });
          }
        }
        for (const op of itemOps) {
          if (op.kind === "add_item" && (op.emailEvidence || op.uploadEvidence)) {
            evidenceById.set(op.opId, {
              ...(op.emailEvidence ? { emailEvidence: op.emailEvidence } : {}),
              ...(op.uploadEvidence ? { uploadEvidence: op.uploadEvidence } : {}),
            });
          }
        }
        const appliedState = applyProposalOpsToDraftState(
          {
            title: "",
            destination: "",
            startDate: "",
            endDate: "",
            chosenZone: null,
            place: null,
            budgetAmount: "",
            budgetCurrency: formRef.current.budgetCurrency,
            zoneTouched: false,
            touchedFields: [],
            proposedDetails: null,
            draftItems: prevEntries.map((e) => ({ clientId: e.opId, item: e.item })),
            messages: [],
          },
          summary,
          itemOps,
        );
        const nextEntries: DraftItemEntry[] = appliedState.draftItems.slice(0, MAX_INITIAL_ITEMS).map((d) => ({
          opId: d.clientId,
          item: d.item,
          ...(evidenceById.get(d.clientId) ?? {}),
        }));
        setDraftItems(nextEntries);
        markLocalDirty();
      }

      if (autoFilled > 0 || conflictsCount > 0 || addedCount > 0 || editedCount > 0 || deletedCount > 0) {
        const parts = [
          ...(autoFilled > 0 ? ["filled trip details"] : conflictsCount > 0 ? ["proposed trip updates"] : []),
          ...(addedCount > 0 ? [`staged ${plural(addedCount, "event")}`] : []),
          ...(editedCount > 0 ? [`updated ${plural(editedCount, "event")}`] : []),
          ...(deletedCount > 0 ? [`removed ${plural(deletedCount, "event")}`] : []),
        ];
        const canUndoItems = editedCount > 0 || deletedCount > 0;
        toast({
          message: `AI ${parts.join(" and ")} on the plan.`,
          actionLabel: canUndoItems ? "Undo" : undefined,
          onAction: canUndoItems
            ? () => {
                setDraftItems(prevEntries);
                markLocalDirty();
                toast({ message: "Reverted AI draft changes.", quiet: true });
              }
            : undefined,
          quiet: !canUndoItems,
        });
      }
    },
    [markLocalDirty, toast],
  );

  function undoAiFill() {
    if (!aiFillBackup) return;
    const t = touchedRef.current;
    const has = (f: DetailField) => aiFillBackup.fields.includes(f) && !t.has(f);
    setForm((prev) =>
      patchFormDetails(prev, {
        ...Object.fromEntries(TEXT_DETAIL_KEYS.filter(has).map((k) => [k, aiFillBackup[k] ?? ""])),
        ...(has("timeZone") ? { timeZone: aiFillBackup.chosenZone ?? null } : {}),
        ...(has("budget")
          ? { budgetAmount: aiFillBackup.budgetAmount ?? "", budgetCurrency: aiFillBackup.budgetCurrency }
          : {}),
      }),
    );
    setAiFillBackup(null);
    markLocalDirty();
    toast({ message: "Reverted AI-filled trip details.", quiet: true });
  }

  function applyProposedDetails() {
    if (!proposedDetails) return;
    const allow = (k: DetailField) => !deselectedDetailFields.includes(k);
    const patch: Partial<FormFields> & { timeZone?: string } = {};
    for (const k of TEXT_DETAIL_KEYS) {
      if (allow(k) && proposedDetails[k] !== undefined) patch[k] = proposedDetails[k]!;
    }
    if (allow("timeZone") && proposedDetails.timeZone !== undefined) patch.timeZone = proposedDetails.timeZone;
    if (allow("budget") && proposedDetails.budget !== undefined) {
      if (proposedDetails.budget === null) patch.budgetAmount = "";
      else {
        patch.budgetAmount = proposedDetails.budget.amount;
        patch.budgetCurrency = proposedDetails.budget.currency;
      }
    }
    if (Object.keys(patch).length === 0) return;
    setForm((prev) => patchFormDetails(prev, patch, true));
    setProposedDetails(null);
    setDeselectedDetailFields([]);
    clearFeedback();
    markLocalDirty();
    toast({ message: "Applied selected AI trip details.", quiet: true });
  }

  function askAiAboutDraftItem(_opId: string, item: AiProposedItem) {
    const date = proposedItemDate(item);
    const time = proposedItemTime(item);
    const when = [date, time].filter(Boolean).join(" · ");
    draftAskSeqRef.current += 1;
    setDraftPrefill({
      id: draftAskSeqRef.current,
      text: `About "${item.title}"${when ? ` (${when})` : ""}: `,
    });
    setMobilePane("chat");
  }

  const err = (path: string) => fieldError(errors, path);
  const aria = (id: string) => fieldAria(errors, "ntw-", id);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    clearFeedback();
    const cleaned = cleanMsgs(messages);
    const payload = {
      title: form.title,
      destination: form.destination,
      startDate: form.startDate,
      endDate: form.endDate,
      timeZone,
      budget: form.budgetAmount.trim() ? { amount: form.budgetAmount.trim(), currency: form.budgetCurrency } : null,
      ...(draftItems.length > 0 ? { initialItems: draftItems.slice(0, MAX_INITIAL_ITEMS).map((d) => d.item) } : {}),
      ...(cleaned.length > 0 ? { initialMessages: cleaned } : {}),
      clearSavedDraft: true,
    };
    const parsed = createTripSchema.safeParse(payload);
    if (!parsed.success) {
      const fe = toFieldErrors(parsed.error);
      setErrors(fe);
      setFormMessage(
        proposedDetails
          ? "Check the highlighted fields above — or apply the AI proposed trip details first."
          : "Check the highlighted fields before creating the trip.",
      );
      setMobilePane("plan");
      return focusFirstFieldError(fe, "ntw-");
    }
    setSubmitting(true);
    const res = await api<TripSummaryDTO>("POST", "/api/trips", payload);
    if (res.ok) {
      submittedRef.current = true;
      return router.replace(aiConfigured ? `/trips/${res.data.id}?chat=1` : `/trips/${res.data.id}`);
    }
    setSubmitting(false);
    setErrors(res.fields);
    setFormMessage(res.message);
    setMobilePane("plan");
    focusFirstFieldError(res.fields, "ntw-");
  }

  async function handleConfirmReset() {
    if (resetting || submitting) return;
    setResetting(true);
    const res = await api<void>("DELETE", "/api/ai/draft");
    setResetting(false);
    if (!res.ok) return toast({ message: res.message });
    setConfirmReset(false);
    setForm(EMPTY_FORM(defaultCurr));
    touchedRef.current = new Set();
    setTouchedFields([]);
    setProposedDetails(null);
    setDeselectedDetailFields([]);
    setAiFillBackup(null);
    setDraftItems([]);
    setMessages([]);
    setActiveDraftRun(null);
    clearFeedback();
    dirtyLocalRef.current = false;
    localEditSeqRef.current = 0;
    setDirtyLocal(false);
    setLocalEditSeq(0);
    toast({ message: "Cleared new trip draft.", quiet: true });
    focusById("ntw-title");
  }

  const handleJumpToPlan = useCallback(() => {
    setMobilePane("plan");
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLElement>("[data-proposed-details], [data-proposed-itinerary], [data-live-trip-preview]")
        ?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
    });
  }, []);

  const [proposedCount, isFormReady] = [
    draftItems.length + (proposedDetails ? 1 : 0),
    Boolean(form.title.trim() && form.destination.trim() && form.startDate && form.endDate && timeZone),
  ];
  const validDates = isDate(form.startDate) && isDate(form.endDate) && form.endDate >= form.startDate;
  const previewDays = validDates ? daysBetween(form.startDate, form.endDate) + 1 : null;
  const fmtB = (b: AiMoney) => {
    try {
      return formatMoney(b.amount, b.currency);
    } catch {
      return `${b.amount} ${b.currency}`;
    }
  };
  const previewBudget = form.budgetAmount.trim()
    ? fmtB({ amount: form.budgetAmount.trim(), currency: form.budgetCurrency })
    : null;

  const previewFacts = [
    {
      label: "Dates",
      muted: !validDates,
      value: validDates ? `${dateRangeLabel(form)} · ${plural(previewDays!, "day")}` : "Not set",
    },
    { label: "Time zone", muted: false, value: timeZone },
    { label: "Budget", muted: !previewBudget, value: previewBudget ?? "Optional" },
  ];

  const proposedFacts: Array<{ key: DetailField; label: string; value: string }> = proposedDetails
    ? [
        proposedDetails.title ? { key: "title" as const, label: "Trip name", value: proposedDetails.title } : null,
        proposedDetails.destination
          ? { key: "destination" as const, label: "Destination", value: proposedDetails.destination }
          : null,
        proposedDetails.startDate
          ? { key: "startDate" as const, label: "Start date", value: fmtDay(proposedDetails.startDate) }
          : null,
        proposedDetails.endDate
          ? { key: "endDate" as const, label: "End date", value: fmtDay(proposedDetails.endDate) }
          : null,
        proposedDetails.timeZone
          ? { key: "timeZone" as const, label: "Time zone", value: proposedDetails.timeZone }
          : null,
        proposedDetails.budget !== undefined
          ? {
              key: "budget" as const,
              label: "Budget",
              value: proposedDetails.budget ? fmtB(proposedDetails.budget) : "No budget",
            }
          : null,
      ].filter((x): x is { key: DetailField; label: string; value: string } => x !== null)
    : [];
  const selectedProposedCount = proposedFacts.filter((f) => !deselectedDetailFields.includes(f.key)).length;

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
                  {proposedCount > 0 ? (
                    <span className={styles.tabBadge} aria-label={`${proposedCount} proposed`}>
                      {proposedCount}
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
                  {activeDraftRun ? <span className="ai-running-dot" aria-label="AI running" /> : null}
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
                <Link
                  className={cx("mono", styles.back)}
                  href="/"
                  onClick={async (e) => {
                    if (submitting || !dirtyLocalRef.current || !hasDraft) return;
                    e.preventDefault();
                    await api<NewTripDraftStateDTO>("PUT", "/api/ai/draft", currentPersistedDraft);
                    dirtyLocalRef.current = false;
                    setDirtyLocal(false);
                    router.push("/");
                  }}
                >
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
              <div className="cluster-sm">
                <h1 tabIndex={-1} className={styles.title}>
                  New trip
                </h1>
                {activeDraftRun ? (
                  <span className="ai-running-pill" role="status" data-draft-ai-running>
                    <span className="ai-running-dot" aria-hidden="true" />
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
                    closeReset();
                  }
                }}
              >
                <p className={styles.leaveText}>Clear this draft and start fresh?</p>
                <div className="cluster">
                  <Button ref={keepDraftBtnRef} variant="quiet" disabled={resetting} onClick={closeReset}>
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
                  <h2 className={cx(styles.previewTitle, !form.title.trim() && styles.previewMuted)}>
                    {form.title.trim() || "Untitled trip"}
                  </h2>
                  <p className={cx(styles.previewDest, !form.destination.trim() && styles.previewMuted)}>
                    {form.destination.trim() || "Destination not set yet"}
                  </p>
                </div>
                {aiFillBackup ? (
                  <div className="cluster-sm">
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
                {previewFacts.map((f) => (
                  <div key={f.label} className={styles.previewFact}>
                    <dt className="mono">{f.label}</dt>
                    <dd className={cx(f.muted && styles.previewMuted)}>{f.value}</dd>
                  </div>
                ))}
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
                <div className="cluster-between">
                  <div className="cluster">
                    <Tag tone="need">AI proposed update</Tag>
                    <strong className={styles.proposedDetailsSummary}>{proposedDetails.summary}</strong>
                  </div>
                </div>
                <div className={styles.proposedGrid}>
                  {proposedFacts.map((f) => {
                    const checked = !deselectedDetailFields.includes(f.key);
                    return (
                      <label key={f.key} className={styles.proposedFactCheck}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const nextChecked = e.target.checked;
                            setDeselectedDetailFields((prev) =>
                              nextChecked ? prev.filter((k) => k !== f.key) : [...new Set([...prev, f.key])],
                            );
                          }}
                        />
                        <span className={styles.proposedFact}>
                          <span className={cx("mono", styles.proposedFactLabel)}>{f.label}</span>
                          <span>{f.value}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
                <div className="cluster">
                  <Button variant="fill" disabled={selectedProposedCount === 0} onClick={applyProposedDetails}>
                    {selectedProposedCount < proposedFacts.length ? "Apply selected" : "Apply details"}
                  </Button>
                  <Button
                    variant="quiet"
                    className={styles.proposedDismiss}
                    onClick={() => {
                      setProposedDetails(null);
                      setDeselectedDetailFields([]);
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
                      value={form.title}
                      onChange={(e) => updateField("title", { title: e.target.value })}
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
                      value={form.destination}
                      onChange={(destination) =>
                        updateField("destination", {
                          destination,
                          ...(form.place && destination !== form.place.label ? { place: null } : {}),
                        })
                      }
                      onPick={(place) =>
                        updateField("destination", {
                          place,
                          ...(!form.zoneTouched && place.timeZones[0] ? { chosenZone: place.timeZones[0] } : {}),
                        })
                      }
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
                        value={form.startDate}
                        onChange={(e) =>
                          updateField("startDate", {
                            startDate: e.target.value,
                            ...(e.target.value && (!form.endDate || form.endDate < e.target.value)
                              ? { endDate: e.target.value }
                              : {}),
                          })
                        }
                        {...aria("startDate")}
                      />
                    </Field>
                    <Field label="End date" htmlFor="ntw-endDate" error={err("endDate")} errorId="ntw-endDate-err">
                      <input
                        id="ntw-endDate"
                        type="date"
                        value={form.endDate}
                        min={form.startDate || undefined}
                        onChange={(e) => updateField("endDate", { endDate: e.target.value })}
                        {...aria("endDate")}
                      />
                    </Field>
                  </FieldGrid>
                </SectionFrame>
                <SectionFrame title="Time zone">
                  <TimeZoneSelect
                    id="ntw-timeZone"
                    value={timeZone}
                    onChange={(chosenZone) => updateField("timeZone", { chosenZone, zoneTouched: true })}
                    place={form.place}
                    currentZone={null}
                    fromPlace={!form.zoneTouched && form.place !== null}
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
                      amount={form.budgetAmount}
                      currency={form.budgetCurrency}
                      onAmount={(budgetAmount) => updateField("budget", { budgetAmount })}
                      onCurrency={(budgetCurrency) => updateField("budget", { budgetCurrency })}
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
              startDate={form.startDate}
              endDate={form.endDate}
              recentCurrencies={recentCurrencies}
              fallbackCurrency={form.budgetCurrency}
              onUpdate={(opId, item) => {
                setDraftItems((prev) => prev.map((d) => (d.opId === opId ? { ...d, item } : d)));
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
              onAskAi={aiConfigured ? askAiAboutDraftItem : undefined}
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
          draftPrefill={draftPrefill}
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
