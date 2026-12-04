"use client";

import { useId, useMemo, useState } from "react";
import {
  IDEA_TYPES,
  type IdeaStarResultDTO,
  type IdeaType,
  type PlanItemDTO,
  type TripDetailDTO,
  type TripIdeaDTO,
} from "@/shared/dto";
import { providerLabel } from "@/shared/map-links";
import { formatMoney, PAID_AMOUNT_PATTERN, trimAmount } from "@/shared/money";
import { parsePastedIdeaLink } from "@/shared/quick-add";
import { dateRange } from "@/shared/time";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button, ButtonLink } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { Field } from "@/components/ui/Field/Field";
import { CheckIcon, EditIcon, PinIcon, PlusIcon, SparkleIcon, StarIcon, TrashIcon } from "@/components/ui/Icon/icons";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { SegmentedControl } from "@/components/ui/SegmentedControl/SegmentedControl";
import { Tag } from "@/components/ui/Tag/Tag";
import { useToast } from "@/components/ui/Toast/Toast";
import { api, markOwnWrite } from "@/lib/api";
import { focusById } from "@/lib/dom";
import { fmtDay, plural, TYPE_LABEL } from "@/lib/format";
import { useOnline } from "@/lib/map-support";
import { useBusyAction } from "@/lib/use-action";
import { reconcileAddedItem } from "../trip-page-state";
import styles from "./IdeasView.module.css";

type Props = {
  trip: TripDetailDTO["trip"];
  ideas: TripIdeaDTO[];
  canEdit: boolean;
  aiConfigured: boolean;
  defaultCurrency: string;
  recentCurrencies: string[];
  onBrainstormWithAi?: () => void;
  onPromoted: (item: PlanItemDTO) => void;
  onIdeasChange: (updater: (prev: TripIdeaDTO[]) => TripIdeaDTO[]) => void;
  onScheduleRefresh: () => void;
};

type IdeaDraft = { title: string; type: IdeaType; location: string; amount: string; currency: string; notes: string };
type PromoteDraft = {
  localDate: string;
  localTime: string;
  durationMinutes: string;
  bookingStatus: "not_required" | "needs_booking";
};

const emptyDraft = (currency: string): IdeaDraft => ({
  title: "",
  type: "activity",
  location: "",
  amount: "",
  currency,
  notes: "",
});

const mergeIdeaLink = (links: Array<{ label: string; url: string }>, parsed: { label: string; url: string }) =>
  links.some((l) => l.url === parsed.url) ? links : [...links, { label: parsed.label, url: parsed.url }].slice(0, 20);

function IdeaCoreFields({
  draft,
  setDraft,
  fid,
  prefix,
  recentCurrencies,
  currencyLabel,
  writeAttr,
  autoFocusTitle,
  titlePlaceholder,
  notesPlaceholder,
  onTitlePaste,
  onTitleChange,
  middleSlot,
}: {
  draft: IdeaDraft;
  setDraft: (fn: (prev: IdeaDraft) => IdeaDraft) => void;
  fid: (name: string) => string;
  prefix: string;
  recentCurrencies: string[];
  currencyLabel: string;
  writeAttr?: boolean;
  autoFocusTitle?: boolean;
  titlePlaceholder?: string;
  notesPlaceholder?: string;
  onTitlePaste?: (e: React.ClipboardEvent<HTMLInputElement>) => void;
  onTitleChange?: (val: string) => void;
  middleSlot?: React.ReactNode;
}) {
  const dw = writeAttr ? { "data-idea-write": true } : {};
  return (
    <>
      <div className={styles.rowTwo}>
        <Field label="Title" htmlFor={fid(`${prefix}title`)}>
          <input
            id={fid(`${prefix}title`)}
            value={draft.title}
            onPaste={onTitlePaste}
            onChange={(e) =>
              onTitleChange ? onTitleChange(e.target.value) : setDraft((d) => ({ ...d, title: e.target.value }))
            }
            placeholder={titlePlaceholder}
            maxLength={200}
            autoFocus={autoFocusTitle}
            {...dw}
          />
        </Field>
        <Field label="Type" htmlFor={fid(`${prefix}type`)}>
          <select
            id={fid(`${prefix}type`)}
            value={draft.type}
            onChange={(e) => setDraft((d) => ({ ...d, type: e.target.value as IdeaType }))}
            {...dw}
          >
            {IDEA_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className={styles.rowTwo}>
        <Field label="Place" htmlFor={fid(`${prefix}location`)}>
          <input
            id={fid(`${prefix}location`)}
            value={draft.location}
            onChange={(e) => setDraft((d) => ({ ...d, location: e.target.value }))}
            placeholder={prefix ? undefined : "Neighborhood or address (optional)"}
            maxLength={500}
            {...dw}
          />
        </Field>
        <Field label="Estimated price" htmlFor={fid(`${prefix}amount`)}>
          <MoneyInput
            amountId={fid(`${prefix}amount`)}
            currencyId={fid(`${prefix}currency`)}
            amount={draft.amount}
            currency={draft.currency}
            onAmount={(val) => setDraft((d) => ({ ...d, amount: val }))}
            onCurrency={(val) => setDraft((d) => ({ ...d, currency: val }))}
            recent={recentCurrencies}
            currencyLabel={currencyLabel}
            placeholder="Optional"
          />
        </Field>
      </div>
      {middleSlot}
      <Field label="Notes" htmlFor={fid(`${prefix}notes`)}>
        <textarea
          id={fid(`${prefix}notes`)}
          className={styles.notesInput}
          rows={2}
          value={draft.notes}
          onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))}
          placeholder={notesPlaceholder}
          maxLength={5000}
          {...dw}
        />
      </Field>
    </>
  );
}

/** IDEA-1, IDEA-2, IDEA-4: Unscheduled shortlist of candidate places, restaurants, stays, and activities. */
export function IdeasView({
  trip,
  ideas,
  canEdit,
  aiConfigured,
  defaultCurrency,
  recentCurrencies,
  onBrainstormWithAi,
  onPromoted,
  onIdeasChange,
  onScheduleRefresh,
}: Props) {
  const toast = useToast();
  const idPrefix = useId();
  const fid = (name: string) => `${idPrefix}-${name}`;
  const offline = !useOnline();
  const tripDates = useMemo(() => dateRange(trip.startDate, trip.endDate), [trip.startDate, trip.endDate]);

  const [sortMode, setSortMode] = useState<"starred" | "added">("starred");
  const [starringIds, setStarringIds] = useState<Record<string, boolean>>({});

  const orderedIdeas = useMemo(() => {
    if (sortMode === "added") return ideas;
    return ideas
      .map((idea, index) => ({ idea, index }))
      .sort((a, b) => b.idea.starCount - a.idea.starCount || a.index - b.index)
      .map((entry) => entry.idea);
  }, [ideas, sortMode]);

  const [addDraft, setAddDraft] = useState<IdeaDraft>(() => emptyDraft(defaultCurrency));
  const [links, setLinks] = useState<Array<{ label: string; url: string }>>([]);
  const [linkDraft, setLinkDraft] = useState("");
  const addAct = useBusyAction();
  const promoteAct = useBusyAction();
  const editAct = useBusyAction();

  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [promoteDraft, setPromoteDraft] = useState<PromoteDraft>({
    localDate: tripDates[0] ?? "",
    localTime: "",
    durationMinutes: "",
    bookingStatus: "not_required",
  });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<IdeaDraft>(() => emptyDraft(defaultCurrency));

  function applyPastedUrl(rawUrl: string, overwriteTitle: boolean): boolean {
    const parsed = parsePastedIdeaLink(rawUrl);
    if (!parsed) return false;
    setLinks((prev) => mergeIdeaLink(prev, parsed));
    setAddDraft((d) => ({
      ...d,
      title: overwriteTitle || !d.title.trim() ? parsed.suggestedTitle : d.title,
      location: parsed.suggestedLocation && !d.location.trim() ? parsed.suggestedLocation : d.location,
    }));
    return true;
  }

  function handleLinkDraftAdd() {
    if (!linkDraft.trim()) return;
    if (!applyPastedUrl(linkDraft, false)) return addAct.setError("Use a valid http:// or https:// link.");
    addAct.setError(null);
    setLinkDraft("");
  }

  function validateAmount(
    raw: string,
    act: ReturnType<typeof useBusyAction>,
    focusTarget?: string,
  ): string | null | false {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (!PAID_AMOUNT_PATTERN.test(trimmed)) {
      act.setError("Use zero or more, with up to 2 decimals.");
      if (focusTarget) focusById(fid(focusTarget));
      return false;
    }
    return trimmed;
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!canEdit) return;
    addAct.setError(null);

    let [effectiveTitle, effectiveLocation, effectiveLinks] = [addDraft.title.trim(), addDraft.location.trim(), links];
    const absorb = (raw: string, requireValid: boolean) => {
      const parsed = parsePastedIdeaLink(raw);
      if (!parsed) return !requireValid;
      if (!effectiveTitle || !requireValid) effectiveTitle = parsed.suggestedTitle;
      if (parsed.suggestedLocation && !effectiveLocation) effectiveLocation = parsed.suggestedLocation;
      effectiveLinks = mergeIdeaLink(effectiveLinks, parsed);
      return true;
    };

    absorb(effectiveTitle, false);
    if (linkDraft.trim() && !absorb(linkDraft.trim(), true)) {
      addAct.setError("Use a valid http:// or https:// link.");
      return focusById(fid("link"));
    }
    if (!effectiveTitle) {
      addAct.setError("Give the idea a title.");
      return focusById(fid("title"));
    }
    const trimmedAmount = validateAmount(addDraft.amount, addAct, "amount");
    if (trimmedAmount === false) return;

    const prevDraft = addDraft;
    const prevLinks = links;
    const prevLinkDraft = linkDraft;
    const tempId = `opt-idea-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const nowIso = new Date().toISOString();
    const estimatedPrice = trimmedAmount ? { amount: trimmedAmount, currency: addDraft.currency } : null;
    const notes = addDraft.notes.trim() || null;
    const optimisticIdea: TripIdeaDTO = {
      id: tempId,
      type: addDraft.type,
      title: effectiveTitle,
      location: effectiveLocation || null,
      notes,
      links: effectiveLinks,
      estimatedPrice,
      source: "manual",
      starCount: 0,
      starredByMe: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    onIdeasChange((prev) => [...prev, optimisticIdea]);
    setAddDraft((d) => ({ ...emptyDraft(d.currency), type: d.type }));
    setLinks([]);
    setLinkDraft("");
    focusById(fid("title"));
    markOwnWrite();

    const res = await api<TripIdeaDTO>("POST", `/api/trips/${trip.id}/ideas`, {
      type: prevDraft.type,
      title: effectiveTitle,
      location: effectiveLocation || null,
      notes,
      links: effectiveLinks,
      estimatedPrice,
    });
    if (!res.ok) {
      onIdeasChange((prev) => prev.filter((i) => i.id !== tempId));
      setAddDraft(prevDraft);
      setLinks(prevLinks);
      setLinkDraft(prevLinkDraft);
      addAct.setError(res.message);
      toast({ message: res.message });
      return;
    }
    onIdeasChange((prev) => reconcileAddedItem(prev, tempId, res.data));
    markOwnWrite();
    onScheduleRefresh();
    toast({ message: `Saved "${res.data.title}" to Ideas.`, quiet: true });
  }

  async function submitPromote(e: React.FormEvent, idea: TripIdeaDTO) {
    e.preventDefault();
    if (!canEdit || idea.id.startsWith("opt-idea-")) return;
    promoteAct.setError(null);
    const durRaw = promoteDraft.durationMinutes.trim();
    let durationMinutes: number | null = null;
    if (durRaw) {
      const parsed = Number(durRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 20160)
        return promoteAct.setError("Use whole minutes between 1 and 20160.");
      durationMinutes = parsed;
    }
    if (promoteDraft.localTime && !promoteDraft.localDate)
      return promoteAct.setError("Choose a trip day to set a time, or clear the time.");

    const snapshotIdx = ideas.findIndex((i) => i.id === idea.id);
    const draftSnapshot = promoteDraft;
    setPromotingId(null);
    onIdeasChange((prev) => prev.filter((i) => i.id !== idea.id));
    markOwnWrite();

    const res = await api<{ item: PlanItemDTO; deletedIdeaId: string }>(
      "POST",
      `/api/trips/${trip.id}/ideas/${idea.id}/promote`,
      {
        localDate: draftSnapshot.localDate || null,
        localTime: draftSnapshot.localDate && draftSnapshot.localTime ? draftSnapshot.localTime : null,
        durationMinutes,
        bookingStatus: draftSnapshot.bookingStatus,
      },
    );
    if (!res.ok) {
      onIdeasChange((prev) => {
        if (prev.some((i) => i.id === idea.id)) return prev;
        const next = [...prev];
        next.splice(Math.min(Math.max(0, snapshotIdx), next.length), 0, idea);
        return next;
      });
      setPromoteDraft(draftSnapshot);
      setPromotingId(idea.id);
      promoteAct.setError(res.message);
      toast({ message: res.message });
      return;
    }
    onPromoted(res.data.item);
  }

  async function submitEdit(e: React.FormEvent, idea: TripIdeaDTO) {
    e.preventDefault();
    if (!canEdit || idea.id.startsWith("opt-idea-")) return;
    editAct.setError(null);
    const trimmedTitle = editDraft.title.trim();
    if (!trimmedTitle) return editAct.setError("Give the idea a title.");
    const trimmedAmount = validateAmount(editDraft.amount, editAct);
    if (trimmedAmount === false) return;

    const snapshot = idea;
    const draftSnapshot = editDraft;
    const estimatedPrice = trimmedAmount ? { amount: trimmedAmount, currency: editDraft.currency } : null;
    const location = editDraft.location.trim() || null;
    const notes = editDraft.notes.trim() || null;
    onIdeasChange((prev) =>
      prev.map((i) =>
        i.id === idea.id ? { ...i, title: trimmedTitle, type: editDraft.type, location, notes, estimatedPrice } : i,
      ),
    );
    setEditingId(null);
    markOwnWrite();

    const res = await api<TripIdeaDTO>("PATCH", `/api/trips/${trip.id}/ideas/${idea.id}`, {
      title: trimmedTitle,
      type: draftSnapshot.type,
      location,
      notes,
      estimatedPrice,
    });
    if (!res.ok) {
      onIdeasChange((prev) => prev.map((i) => (i.id === idea.id ? snapshot : i)));
      setEditDraft(draftSnapshot);
      setEditingId(idea.id);
      editAct.setError(res.message);
      toast({ message: res.message });
      return;
    }
    onIdeasChange((prev) => prev.map((i) => (i.id === idea.id ? res.data : i)));
    markOwnWrite();
    onScheduleRefresh();
    toast({ message: "Idea updated.", quiet: true });
  }

  const closeInline = (which: "edit" | "promote") => {
    if (which === "edit") {
      setEditingId(null);
      editAct.setError(null);
    } else {
      setPromotingId(null);
      promoteAct.setError(null);
    }
  };
  const onEscClose = (which: "edit" | "promote") => (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closeInline(which);
    }
  };

  async function handleDelete(idea: TripIdeaDTO) {
    if (!canEdit || idea.id.startsWith("opt-idea-")) return;
    const snapshotIdx = ideas.findIndex((i) => i.id === idea.id);
    if (promotingId === idea.id) setPromotingId(null);
    if (editingId === idea.id) setEditingId(null);
    onIdeasChange((prev) => prev.filter((i) => i.id !== idea.id));
    markOwnWrite();

    const res = await api<void>("DELETE", `/api/trips/${trip.id}/ideas/${idea.id}`);
    if (!res.ok) {
      onIdeasChange((prev) => {
        if (prev.some((i) => i.id === idea.id)) return prev;
        const next = [...prev];
        next.splice(Math.min(Math.max(0, snapshotIdx), next.length), 0, idea);
        return next;
      });
      return toast({ message: res.message });
    }
    markOwnWrite();
    onScheduleRefresh();
    toast({ message: `Removed "${idea.title}".`, quiet: true });
  }

  async function handleToggleStar(idea: TripIdeaDTO) {
    if (!canEdit || offline || idea.id.startsWith("opt-idea-") || starringIds[idea.id]) return;
    const prevStarred = idea.starredByMe;
    const prevCount = idea.starCount;
    const nextStarred = !prevStarred;
    const nextCount = Math.max(0, prevCount + (nextStarred ? 1 : -1));
    setStarringIds((curr) => ({ ...curr, [idea.id]: true }));
    onIdeasChange((prev) =>
      prev.map((i) => (i.id === idea.id ? { ...i, starCount: nextCount, starredByMe: nextStarred } : i)),
    );
    markOwnWrite();

    const res = await api<IdeaStarResultDTO>("POST", `/api/trips/${trip.id}/ideas/${idea.id}/star`, {
      starred: nextStarred,
    });
    setStarringIds((curr) => {
      const next = { ...curr };
      delete next[idea.id];
      return next;
    });
    if (!res.ok) {
      onIdeasChange((prev) =>
        prev.map((i) => (i.id === idea.id ? { ...i, starCount: prevCount, starredByMe: prevStarred } : i)),
      );
      return toast({ message: res.message });
    }
    onIdeasChange((prev) =>
      prev.map((i) =>
        i.id === idea.id ? { ...i, starCount: res.data.starCount, starredByMe: res.data.starredByMe } : i,
      ),
    );
    markOwnWrite();
    onScheduleRefresh();
  }

  return (
    <section className={styles.overview} id="ideas" aria-labelledby="ideas-title" data-ideas-view>
      <div className={styles.intro}>
        <p className="mono">For this trip</p>
        <h2 id="ideas-title" tabIndex={-1}>
          Ideas
        </h2>
        <p>
          {ideas.length > 0
            ? `${plural(ideas.length, "saved idea")} off the schedule. Promote any candidate to a day when you are ready.`
            : "Save restaurants, sights, and backup spots here before committing them to a day."}
        </p>
        {ideas.length > 1 ? (
          <div className={styles.sortWrap}>
            <SegmentedControl
              mode="group"
              size="sm"
              aria-label="Sort ideas"
              data-ideas-sort
              value={sortMode}
              onChange={setSortMode}
              options={[
                { value: "starred", label: "Top starred" },
                { value: "added", label: "Order added" },
              ]}
            />
          </div>
        ) : null}
        {canEdit && aiConfigured && onBrainstormWithAi ? (
          <div className={styles.introActions}>
            <Button variant="outline" data-idea-write data-ideas-ai onClick={onBrainstormWithAi}>
              <SparkleIcon /> Brainstorm with AI
            </Button>
          </div>
        ) : null}
        {!canEdit ? <p className="note">Read only. {trip.ownerName ?? "The owner"} and editors manage ideas.</p> : null}
      </div>

      <div className={styles.content}>
        {canEdit ? (
          <Card className={styles.addCard}>
            <form className={styles.addForm} onSubmit={(e) => void handleAdd(e)} noValidate data-idea-add-form>
              <div className={styles.addHead}>
                <h3 className={styles.addHeading}>Add an idea</h3>
                <span className="muted">Not on the itinerary or budget until promoted</span>
              </div>
              {addAct.error ? (
                <Banner tone="danger" role="alert">
                  {addAct.error}
                </Banner>
              ) : null}
              <IdeaCoreFields
                draft={addDraft}
                setDraft={setAddDraft}
                fid={fid}
                prefix=""
                recentCurrencies={recentCurrencies}
                currencyLabel="Idea estimate currency"
                writeAttr
                titlePlaceholder="Matsumoto Shave Ice, or paste a map link…"
                notesPlaceholder="Why it's worth considering, opening hours, tips…"
                onTitlePaste={(e) => {
                  const pasted = e.clipboardData.getData("text");
                  if (pasted && applyPastedUrl(pasted, !addDraft.title.trim())) e.preventDefault();
                }}
                onTitleChange={(val) => {
                  if (/^https?:\/\/\S+$/i.test(val.trim()) && applyPastedUrl(val, true)) return;
                  setAddDraft((d) => ({ ...d, title: val }));
                }}
                middleSlot={
                  <>
                    <Field label="Link (optional)" htmlFor={fid("link")}>
                      <div className={styles.linkInputRow}>
                        <input
                          id={fid("link")}
                          type="url"
                          value={linkDraft}
                          onPaste={(e) => {
                            const pasted = e.clipboardData.getData("text");
                            if (pasted && applyPastedUrl(pasted, false)) {
                              e.preventDefault();
                              setLinkDraft("");
                            }
                          }}
                          onChange={(e) => setLinkDraft(e.target.value)}
                          placeholder="https://maps.google.com/… or website"
                          maxLength={2048}
                          data-idea-write
                        />
                        {linkDraft.trim() ? (
                          <Button
                            type="button"
                            variant="outline"
                            className={styles.compactBtn}
                            onClick={handleLinkDraftAdd}
                          >
                            Attach link
                          </Button>
                        ) : null}
                      </div>
                    </Field>
                    {links.length > 0 ? (
                      <div className={styles.linkChips} aria-label="Attached links">
                        {links.map((l) => (
                          <span key={l.url} className={styles.linkChip} data-idea-link-chip>
                            <span>{l.label}</span>
                            <button
                              type="button"
                              className={styles.linkChipRemove}
                              aria-label={`Remove ${l.label} link`}
                              onClick={() => setLinks((prev) => prev.filter((item) => item.url !== l.url))}
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </>
                }
              />
              <div className={styles.addFooter}>
                <Button type="submit" variant="fill" disabled={addAct.busy} data-idea-write data-idea-add-submit>
                  <PlusIcon />
                  {addAct.busy ? "Saving…" : "Save idea"}
                </Button>
              </div>
            </form>
          </Card>
        ) : null}

        {orderedIdeas.length === 0 ? (
          <Card className={styles.emptyCard}>
            <p className="note">
              No saved ideas yet.
              {canEdit
                ? aiConfigured
                  ? " Add a spot above, or ask the AI Planner to brainstorm candidates for this trip."
                  : " Add a restaurant, viewpoint, or rainy-day backup above."
                : ""}
            </p>
          </Card>
        ) : (
          <ul className={styles.list}>
            {orderedIdeas.map((idea) => {
              const isPromoting = promotingId === idea.id;
              const isEditing = editingId === idea.id;
              const isTemp = idea.id.startsWith("opt-idea-");
              return (
                <li key={idea.id} className={styles.listItem} data-idea-card={idea.id}>
                  <Card className={styles.ideaCard}>
                    {isEditing ? (
                      <form
                        className={styles.editForm}
                        onSubmit={(e) => void submitEdit(e, idea)}
                        onKeyDown={onEscClose("edit")}
                        noValidate
                      >
                        {editAct.error ? (
                          <Banner tone="danger" role="alert">
                            {editAct.error}
                          </Banner>
                        ) : null}
                        <IdeaCoreFields
                          draft={editDraft}
                          setDraft={setEditDraft}
                          fid={fid}
                          prefix={`edit-${idea.id}-`}
                          recentCurrencies={recentCurrencies}
                          currencyLabel="Edit idea estimate currency"
                          autoFocusTitle
                        />
                        <div className={styles.inlineActions}>
                          <Button
                            type="button"
                            variant="quiet"
                            disabled={editAct.busy}
                            onClick={() => closeInline("edit")}
                          >
                            Cancel
                          </Button>
                          <Button type="submit" variant="fill" disabled={editAct.busy}>
                            <CheckIcon />
                            {editAct.busy ? "Saving…" : "Save"}
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="cluster-between">
                          <div className={styles.tags}>
                            <Tag tone="soft">{TYPE_LABEL[idea.type]}</Tag>
                            {idea.source === "ai" ? <Tag tone="soft">AI</Tag> : null}
                            {idea.estimatedPrice ? (
                              <Tag tone="price">
                                {formatMoney(idea.estimatedPrice.amount, idea.estimatedPrice.currency)} · est.
                              </Tag>
                            ) : null}
                            {!canEdit && idea.starCount > 0 ? (
                              <span className={styles.starPill} data-idea-star-pill={idea.id}>
                                <StarIcon filled />
                                <span className={styles.starCount}>{idea.starCount}</span>
                                <span className="visually-hidden"> {plural(idea.starCount, "star")}</span>
                              </span>
                            ) : null}
                          </div>
                          {canEdit ? (
                            <div className={styles.cardActions}>
                              <button
                                type="button"
                                className={styles.starBtn}
                                aria-pressed={idea.starredByMe}
                                aria-label={`${idea.starredByMe ? "Remove star from" : "Star"} ${idea.title} (${plural(idea.starCount, "star")})`}
                                aria-busy={Boolean(starringIds[idea.id]) || undefined}
                                disabled={offline || isTemp}
                                onClick={() => void handleToggleStar(idea)}
                                data-idea-write
                                data-idea-star-btn={idea.id}
                              >
                                <StarIcon filled={idea.starredByMe} />
                                {idea.starCount > 0 ? <span className={styles.starCount}>{idea.starCount}</span> : null}
                              </button>
                              <Button
                                variant={isPromoting ? "quiet" : "outline"}
                                className={styles.compactBtn}
                                disabled={isTemp || promoteAct.busy}
                                onClick={() => {
                                  if (isPromoting) return setPromotingId(null);
                                  setEditingId(null);
                                  editAct.setError(null);
                                  promoteAct.setError(null);
                                  setPromotingId(idea.id);
                                  setPromoteDraft({
                                    localDate: tripDates[0] ?? "",
                                    localTime: "",
                                    durationMinutes: "",
                                    bookingStatus: "not_required",
                                  });
                                }}
                                data-idea-write
                                data-idea-promote-btn={idea.id}
                              >
                                {!isPromoting ? <PlusIcon /> : null}
                                {isPromoting ? "Close" : "Promote to itinerary"}
                              </Button>
                              <Button
                                variant="quiet"
                                className={styles.compactBtn}
                                disabled={isTemp}
                                onClick={() => {
                                  setPromotingId(null);
                                  promoteAct.setError(null);
                                  editAct.setError(null);
                                  setEditingId(idea.id);
                                  setEditDraft({
                                    title: idea.title,
                                    type: idea.type,
                                    location: idea.location ?? "",
                                    amount: idea.estimatedPrice ? trimAmount(idea.estimatedPrice.amount) : "",
                                    currency: idea.estimatedPrice?.currency ?? defaultCurrency,
                                    notes: idea.notes ?? "",
                                  });
                                }}
                                aria-label={`Edit idea ${idea.title}`}
                                data-idea-write
                                data-idea-edit-btn={idea.id}
                              >
                                <EditIcon />
                                Edit
                              </Button>
                              <Button
                                variant="quiet"
                                className={styles.compactBtn}
                                disabled={isTemp}
                                onClick={() => void handleDelete(idea)}
                                aria-label={`Delete idea ${idea.title}`}
                                data-idea-write
                                data-idea-delete-btn={idea.id}
                              >
                                <TrashIcon />
                                Delete
                              </Button>
                            </div>
                          ) : null}
                        </div>

                        <h3 className={styles.ideaTitle}>{idea.title}</h3>
                        {idea.location ? (
                          <p className={styles.place}>
                            <PinIcon />
                            <span>{idea.location}</span>
                          </p>
                        ) : null}
                        {idea.notes ? <p className={styles.notes}>{idea.notes}</p> : null}
                        {idea.links.length > 0 ? (
                          <div className={styles.links}>
                            {idea.links.map((l, idx) => (
                              <ButtonLink key={idx} variant="quiet" external href={l.url}>
                                {l.label} · {providerLabel(l.url)} ↗
                              </ButtonLink>
                            ))}
                          </div>
                        ) : null}

                        {isPromoting ? (
                          <form
                            className={styles.promoteBox}
                            role="region"
                            aria-label={`Promote ${idea.title} to itinerary`}
                            data-idea-promote-form={idea.id}
                            onSubmit={(e) => void submitPromote(e, idea)}
                            onKeyDown={onEscClose("promote")}
                            noValidate
                          >
                            <p className={styles.promoteHeading}>Schedule on itinerary</p>
                            {promoteAct.error ? (
                              <Banner tone="danger" role="alert">
                                {promoteAct.error}
                              </Banner>
                            ) : null}
                            <div className={styles.promoteGrid}>
                              <Field label="Day" htmlFor={fid(`promote-day-${idea.id}`)}>
                                <select
                                  id={fid(`promote-day-${idea.id}`)}
                                  value={promoteDraft.localDate}
                                  onChange={(e) => {
                                    const nextDate = e.target.value;
                                    setPromoteDraft((d) => ({
                                      ...d,
                                      localDate: nextDate,
                                      localTime: nextDate ? d.localTime : "",
                                    }));
                                  }}
                                >
                                  {tripDates.map((d, idx) => (
                                    <option key={d} value={d}>
                                      Day {idx + 1} · {fmtDay(d)}
                                    </option>
                                  ))}
                                  <option value="">Undated</option>
                                </select>
                              </Field>
                              <Field label="Time (optional)" htmlFor={fid(`promote-time-${idea.id}`)}>
                                <input
                                  id={fid(`promote-time-${idea.id}`)}
                                  type="time"
                                  disabled={!promoteDraft.localDate}
                                  value={promoteDraft.localTime}
                                  onChange={(e) => setPromoteDraft((d) => ({ ...d, localTime: e.target.value }))}
                                />
                              </Field>
                              <Field label="Duration (min)" htmlFor={fid(`promote-dur-${idea.id}`)}>
                                <input
                                  id={fid(`promote-dur-${idea.id}`)}
                                  type="number"
                                  min={1}
                                  max={20160}
                                  step={5}
                                  placeholder="Optional"
                                  value={promoteDraft.durationMinutes}
                                  onChange={(e) => setPromoteDraft((d) => ({ ...d, durationMinutes: e.target.value }))}
                                />
                              </Field>
                              <Field label="Booking" htmlFor={fid(`promote-book-${idea.id}`)}>
                                <select
                                  id={fid(`promote-book-${idea.id}`)}
                                  value={promoteDraft.bookingStatus}
                                  onChange={(e) =>
                                    setPromoteDraft((d) => ({
                                      ...d,
                                      bookingStatus: e.target.value as "not_required" | "needs_booking",
                                    }))
                                  }
                                >
                                  <option value="not_required">Not required</option>
                                  <option value="needs_booking">Needs booking</option>
                                </select>
                              </Field>
                            </div>
                            <div className={styles.inlineActions}>
                              <Button
                                type="button"
                                variant="quiet"
                                disabled={promoteAct.busy}
                                onClick={() => closeInline("promote")}
                              >
                                Cancel
                              </Button>
                              <Button
                                type="submit"
                                variant="fill"
                                disabled={promoteAct.busy}
                                data-idea-promote-confirm={idea.id}
                              >
                                <CheckIcon />
                                {promoteAct.busy ? "Adding…" : "Add to itinerary"}
                              </Button>
                            </div>
                          </form>
                        ) : null}
                      </>
                    )}
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
