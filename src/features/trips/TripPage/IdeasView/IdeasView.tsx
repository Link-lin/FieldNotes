"use client";

import { useId, useMemo, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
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
import { api } from "@/lib/api";
import { fmtDay, plural, TYPE_LABEL } from "@/lib/format";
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
};

type PromoteDraft = {
  localDate: string;
  localTime: string;
  durationMinutes: string;
  bookingStatus: "not_required" | "needs_booking";
};

type EditDraft = {
  title: string;
  type: IdeaType;
  location: string;
  amount: string;
  currency: string;
  notes: string;
};

type StarOverride = {
  starCount: number;
  starredByMe: boolean;
  inFlight: boolean;
};

type IdeaSortMode = "starred" | "added";

function subscribeOnline(cb: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("online", cb);
  window.addEventListener("offline", cb);
  return () => {
    window.removeEventListener("online", cb);
    window.removeEventListener("offline", cb);
  };
}

const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;

/**
 * IDEA-1, IDEA-2, IDEA-4: Unscheduled shortlist of candidate places, restaurants, stays, and activities.
 * Owners and editors can add, edit, star, delete, brainstorm via AI Planner, and promote ideas atomically
 * onto any trip day (or Undated) on the live itinerary. Viewers see the shortlist and star counts read-only.
 */
export function IdeasView({
  trip,
  ideas,
  canEdit,
  aiConfigured,
  defaultCurrency,
  recentCurrencies,
  onBrainstormWithAi,
  onPromoted,
}: Props) {
  const router = useRouter();
  const toast = useToast();
  const idPrefix = useId();
  const offline = useSyncExternalStore(subscribeOnline, isOffline, () => false);
  const tripDates = useMemo(() => dateRange(trip.startDate, trip.endDate), [trip.startDate, trip.endDate]);

  // Sort & optimistic collaborative starring state (IDEA-4)
  const [sortMode, setSortMode] = useState<IdeaSortMode>("starred");
  const [prevServerIdeas, setPrevServerIdeas] = useState(ideas);
  const [starOverrides, setStarOverrides] = useState<Record<string, StarOverride>>({});
  if (ideas !== prevServerIdeas) {
    setPrevServerIdeas(ideas);
    if (Object.keys(starOverrides).length > 0) {
      setStarOverrides((prev) => {
        const next: Record<string, StarOverride> = {};
        for (const [id, entry] of Object.entries(prev)) {
          if (entry.inFlight) next[id] = entry;
        }
        return next;
      });
    }
  }

  const orderedIdeas = useMemo(() => {
    const merged = ideas.map((idea, index) => {
      const over = starOverrides[idea.id];
      return {
        idea: over ? { ...idea, starCount: over.starCount, starredByMe: over.starredByMe } : idea,
        index,
      };
    });
    if (sortMode === "starred") {
      merged.sort((a, b) => b.idea.starCount - a.idea.starCount || a.index - b.index);
    }
    return merged.map((entry) => entry.idea);
  }, [ideas, sortMode, starOverrides]);

  // Quick-add form state
  const [title, setTitle] = useState("");
  const [type, setType] = useState<IdeaType>("activity");
  const [location, setLocation] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(defaultCurrency);
  const [notes, setNotes] = useState("");
  const [links, setLinks] = useState<Array<{ label: string; url: string }>>([]);
  const [linkDraft, setLinkDraft] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  // Per-card promote state
  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [promoteDraft, setPromoteDraft] = useState<PromoteDraft>({
    localDate: tripDates[0] ?? "",
    localTime: "",
    durationMinutes: "",
    bookingStatus: "not_required",
  });
  const [promoteError, setPromoteError] = useState<string | null>(null);
  const [promoteBusy, setPromoteBusy] = useState(false);

  // Per-card inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft>({
    title: "",
    type: "activity",
    location: "",
    amount: "",
    currency: defaultCurrency,
    notes: "",
  });
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  // Per-card delete busy state
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fid = (name: string) => `${idPrefix}-${name}`;

  function applyPastedUrl(rawUrl: string, fromTitleField: boolean): boolean {
    const parsed = parsePastedIdeaLink(rawUrl);
    if (!parsed) return false;
    setLinks((prev) =>
      prev.some((l) => l.url === parsed.url) ? prev : [...prev, { label: parsed.label, url: parsed.url }].slice(0, 20),
    );
    if (fromTitleField || !title.trim()) {
      setTitle(parsed.suggestedTitle);
    }
    if (parsed.suggestedLocation && !location.trim()) {
      setLocation(parsed.suggestedLocation);
    }
    return true;
  }

  function handleTitlePaste(e: React.ClipboardEvent<HTMLInputElement>) {
    const pasted = e.clipboardData.getData("text");
    if (!pasted) return;
    if (applyPastedUrl(pasted, !title.trim())) {
      e.preventDefault();
    }
  }

  function handleLinkDraftAdd() {
    if (!linkDraft.trim()) return;
    if (!applyPastedUrl(linkDraft, false)) {
      setAddError("Use a valid http:// or https:// link.");
      return;
    }
    setAddError(null);
    setLinkDraft("");
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!canEdit || adding) return;
    setAddError(null);

    let effectiveTitle = title.trim();
    let effectiveLocation = location.trim();
    let effectiveLinks = links;

    const urlFromTitle = parsePastedIdeaLink(effectiveTitle);
    if (urlFromTitle) {
      effectiveTitle = urlFromTitle.suggestedTitle;
      if (urlFromTitle.suggestedLocation && !effectiveLocation) effectiveLocation = urlFromTitle.suggestedLocation;
      if (!effectiveLinks.some((l) => l.url === urlFromTitle.url)) {
        effectiveLinks = [...effectiveLinks, { label: urlFromTitle.label, url: urlFromTitle.url }].slice(0, 20);
      }
    }
    if (linkDraft.trim()) {
      const urlFromDraft = parsePastedIdeaLink(linkDraft.trim());
      if (!urlFromDraft) {
        setAddError("Use a valid http:// or https:// link.");
        document.getElementById(fid("link"))?.focus();
        return;
      }
      if (!effectiveTitle) effectiveTitle = urlFromDraft.suggestedTitle;
      if (urlFromDraft.suggestedLocation && !effectiveLocation) effectiveLocation = urlFromDraft.suggestedLocation;
      if (!effectiveLinks.some((l) => l.url === urlFromDraft.url)) {
        effectiveLinks = [...effectiveLinks, { label: urlFromDraft.label, url: urlFromDraft.url }].slice(0, 20);
      }
    }

    if (!effectiveTitle) {
      setAddError("Give the idea a title.");
      document.getElementById(fid("title"))?.focus();
      return;
    }
    const trimmedAmount = amount.trim();
    if (trimmedAmount && !PAID_AMOUNT_PATTERN.test(trimmedAmount)) {
      setAddError("Use zero or more, with up to 2 decimals.");
      document.getElementById(fid("amount"))?.focus();
      return;
    }

    setAdding(true);
    const res = await api<TripIdeaDTO>("POST", `/api/trips/${trip.id}/ideas`, {
      type,
      title: effectiveTitle,
      location: effectiveLocation || null,
      notes: notes.trim() || null,
      links: effectiveLinks,
      estimatedPrice: trimmedAmount ? { amount: trimmedAmount, currency } : null,
    });
    setAdding(false);

    if (!res.ok) {
      setAddError(res.fields[0]?.message ?? res.message);
      return;
    }

    setTitle("");
    setLocation("");
    setAmount("");
    setNotes("");
    setLinks([]);
    setLinkDraft("");
    router.refresh();
    toast({ message: `Saved "${res.data.title}" to Ideas.`, quiet: true });
    requestAnimationFrame(() => document.getElementById(fid("title"))?.focus());
  }

  function startPromote(idea: TripIdeaDTO) {
    setEditingId(null);
    setEditError(null);
    setPromoteError(null);
    setPromotingId(idea.id);
    setPromoteDraft({
      localDate: tripDates[0] ?? "",
      localTime: "",
      durationMinutes: "",
      bookingStatus: "not_required",
    });
  }

  async function submitPromote(e: React.FormEvent, idea: TripIdeaDTO) {
    e.preventDefault();
    if (!canEdit || promoteBusy) return;
    setPromoteError(null);

    const durRaw = promoteDraft.durationMinutes.trim();
    let durationMinutes: number | null = null;
    if (durRaw) {
      const parsed = Number(durRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 20160) {
        setPromoteError("Use whole minutes between 1 and 20160.");
        return;
      }
      durationMinutes = parsed;
    }
    if (promoteDraft.localTime && !promoteDraft.localDate) {
      setPromoteError("Choose a trip day to set a time, or clear the time.");
      return;
    }

    setPromoteBusy(true);
    const res = await api<{ item: PlanItemDTO; deletedIdeaId: string }>(
      "POST",
      `/api/trips/${trip.id}/ideas/${idea.id}/promote`,
      {
        localDate: promoteDraft.localDate || null,
        localTime: promoteDraft.localDate && promoteDraft.localTime ? promoteDraft.localTime : null,
        durationMinutes,
        bookingStatus: promoteDraft.bookingStatus,
      },
    );
    setPromoteBusy(false);

    if (!res.ok) {
      setPromoteError(res.fields[0]?.message ?? res.message);
      return;
    }

    setPromotingId(null);
    onPromoted(res.data.item);
  }

  function startEdit(idea: TripIdeaDTO) {
    setPromotingId(null);
    setPromoteError(null);
    setEditError(null);
    setEditingId(idea.id);
    setEditDraft({
      title: idea.title,
      type: idea.type,
      location: idea.location ?? "",
      amount: idea.estimatedPrice ? trimAmount(idea.estimatedPrice.amount) : "",
      currency: idea.estimatedPrice?.currency ?? defaultCurrency,
      notes: idea.notes ?? "",
    });
  }

  async function submitEdit(e: React.FormEvent, idea: TripIdeaDTO) {
    e.preventDefault();
    if (!canEdit || editBusy) return;
    setEditError(null);

    const trimmedTitle = editDraft.title.trim();
    if (!trimmedTitle) {
      setEditError("Give the idea a title.");
      return;
    }
    const trimmedAmount = editDraft.amount.trim();
    if (trimmedAmount && !PAID_AMOUNT_PATTERN.test(trimmedAmount)) {
      setEditError("Use zero or more, with up to 2 decimals.");
      return;
    }

    setEditBusy(true);
    const res = await api<TripIdeaDTO>("PATCH", `/api/trips/${trip.id}/ideas/${idea.id}`, {
      title: trimmedTitle,
      type: editDraft.type,
      location: editDraft.location.trim() || null,
      notes: editDraft.notes.trim() || null,
      estimatedPrice: trimmedAmount ? { amount: trimmedAmount, currency: editDraft.currency } : null,
    });
    setEditBusy(false);

    if (!res.ok) {
      setEditError(res.fields[0]?.message ?? res.message);
      return;
    }

    setEditingId(null);
    router.refresh();
    toast({ message: "Idea updated.", quiet: true });
  }

  async function handleDelete(idea: TripIdeaDTO) {
    if (!canEdit || deletingId) return;
    setDeletingId(idea.id);
    const res = await api<void>("DELETE", `/api/trips/${trip.id}/ideas/${idea.id}`);
    setDeletingId(null);
    if (!res.ok) {
      toast({ message: res.message });
      return;
    }
    if (promotingId === idea.id) setPromotingId(null);
    if (editingId === idea.id) setEditingId(null);
    router.refresh();
    toast({ message: `Removed "${idea.title}".`, quiet: true });
  }

  async function handleToggleStar(idea: TripIdeaDTO) {
    if (!canEdit || offline || starOverrides[idea.id]?.inFlight) return;
    const prev = { starCount: idea.starCount, starredByMe: idea.starredByMe };
    const nextStarred = !prev.starredByMe;
    const nextCount = Math.max(0, prev.starCount + (nextStarred ? 1 : -1));

    setStarOverrides((curr) => ({
      ...curr,
      [idea.id]: { starCount: nextCount, starredByMe: nextStarred, inFlight: true },
    }));

    const res = await api<IdeaStarResultDTO>("POST", `/api/trips/${trip.id}/ideas/${idea.id}/star`, {
      starred: nextStarred,
    });

    if (!res.ok) {
      setStarOverrides((curr) => {
        const next = { ...curr };
        delete next[idea.id];
        return next;
      });
      toast({ message: res.message });
      return;
    }

    setStarOverrides((curr) => ({
      ...curr,
      [idea.id]: { starCount: res.data.starCount, starredByMe: res.data.starredByMe, inFlight: false },
    }));
    router.refresh();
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
              {addError ? (
                <Banner tone="danger" role="alert">
                  {addError}
                </Banner>
              ) : null}
              <div className={styles.rowTwo}>
                <Field label="Title" htmlFor={fid("title")}>
                  <input
                    id={fid("title")}
                    value={title}
                    onPaste={handleTitlePaste}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (/^https?:\/\/\S+$/i.test(val.trim()) && applyPastedUrl(val, true)) return;
                      setTitle(val);
                    }}
                    placeholder="Matsumoto Shave Ice, or paste a map link…"
                    maxLength={200}
                    data-idea-write
                  />
                </Field>
                <Field label="Type" htmlFor={fid("type")}>
                  <select
                    id={fid("type")}
                    value={type}
                    onChange={(e) => setType(e.target.value as IdeaType)}
                    data-idea-write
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
                <Field label="Place" htmlFor={fid("location")}>
                  <input
                    id={fid("location")}
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    placeholder="Neighborhood or address (optional)"
                    maxLength={500}
                    data-idea-write
                  />
                </Field>
                <Field label="Estimated price" htmlFor={fid("amount")}>
                  <MoneyInput
                    amountId={fid("amount")}
                    currencyId={fid("currency")}
                    amount={amount}
                    currency={currency}
                    onAmount={setAmount}
                    onCurrency={setCurrency}
                    recent={recentCurrencies}
                    currencyLabel="Idea estimate currency"
                    placeholder="Optional"
                  />
                </Field>
              </div>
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
                    <Button type="button" variant="outline" className={styles.compactBtn} onClick={handleLinkDraftAdd}>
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
              <Field label="Notes" htmlFor={fid("notes")}>
                <textarea
                  id={fid("notes")}
                  className={styles.notesInput}
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Why it's worth considering, opening hours, tips…"
                  maxLength={5000}
                  data-idea-write
                />
              </Field>
              <div className={styles.addFooter}>
                <Button type="submit" variant="fill" disabled={adding} data-idea-write data-idea-add-submit>
                  <PlusIcon />
                  {adding ? "Saving…" : "Save idea"}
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
              const isDeleting = deletingId === idea.id;
              const starBusy = Boolean(starOverrides[idea.id]?.inFlight);
              return (
                <li key={idea.id} className={styles.listItem} data-idea-card={idea.id}>
                  <Card className={styles.ideaCard}>
                    {isEditing ? (
                      <form
                        className={styles.editForm}
                        onSubmit={(e) => void submitEdit(e, idea)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setEditingId(null);
                            setEditError(null);
                          }
                        }}
                        noValidate
                      >
                        {editError ? (
                          <Banner tone="danger" role="alert">
                            {editError}
                          </Banner>
                        ) : null}
                        <div className={styles.rowTwo}>
                          <Field label="Title" htmlFor={fid(`edit-title-${idea.id}`)}>
                            <input
                              id={fid(`edit-title-${idea.id}`)}
                              value={editDraft.title}
                              onChange={(e) => setEditDraft((d) => ({ ...d, title: e.target.value }))}
                              maxLength={200}
                              autoFocus
                            />
                          </Field>
                          <Field label="Type" htmlFor={fid(`edit-type-${idea.id}`)}>
                            <select
                              id={fid(`edit-type-${idea.id}`)}
                              value={editDraft.type}
                              onChange={(e) => setEditDraft((d) => ({ ...d, type: e.target.value as IdeaType }))}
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
                          <Field label="Place" htmlFor={fid(`edit-location-${idea.id}`)}>
                            <input
                              id={fid(`edit-location-${idea.id}`)}
                              value={editDraft.location}
                              onChange={(e) => setEditDraft((d) => ({ ...d, location: e.target.value }))}
                              maxLength={500}
                            />
                          </Field>
                          <Field label="Estimated price" htmlFor={fid(`edit-amount-${idea.id}`)}>
                            <MoneyInput
                              amountId={fid(`edit-amount-${idea.id}`)}
                              currencyId={fid(`edit-currency-${idea.id}`)}
                              amount={editDraft.amount}
                              currency={editDraft.currency}
                              onAmount={(val) => setEditDraft((d) => ({ ...d, amount: val }))}
                              onCurrency={(val) => setEditDraft((d) => ({ ...d, currency: val }))}
                              recent={recentCurrencies}
                              currencyLabel="Edit idea estimate currency"
                              placeholder="Optional"
                            />
                          </Field>
                        </div>
                        <Field label="Notes" htmlFor={fid(`edit-notes-${idea.id}`)}>
                          <textarea
                            id={fid(`edit-notes-${idea.id}`)}
                            className={styles.notesInput}
                            rows={2}
                            value={editDraft.notes}
                            onChange={(e) => setEditDraft((d) => ({ ...d, notes: e.target.value }))}
                            maxLength={5000}
                          />
                        </Field>
                        <div className={styles.inlineActions}>
                          <Button
                            type="button"
                            variant="quiet"
                            disabled={editBusy}
                            onClick={() => {
                              setEditingId(null);
                              setEditError(null);
                            }}
                          >
                            Cancel
                          </Button>
                          <Button type="submit" variant="fill" disabled={editBusy}>
                            <CheckIcon />
                            {editBusy ? "Saving…" : "Save"}
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className={styles.cardTop}>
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
                                aria-busy={starBusy || undefined}
                                disabled={offline}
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
                                disabled={isDeleting || promoteBusy}
                                onClick={() => (isPromoting ? setPromotingId(null) : startPromote(idea))}
                                data-idea-write
                                data-idea-promote-btn={idea.id}
                              >
                                {!isPromoting ? <PlusIcon /> : null}
                                {isPromoting ? "Close" : "Promote to itinerary"}
                              </Button>
                              <Button
                                variant="quiet"
                                className={styles.compactBtn}
                                disabled={isDeleting}
                                onClick={() => startEdit(idea)}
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
                                disabled={isDeleting}
                                onClick={() => void handleDelete(idea)}
                                aria-label={`Delete idea ${idea.title}`}
                                data-idea-write
                                data-idea-delete-btn={idea.id}
                              >
                                <TrashIcon />
                                {isDeleting ? "Removing…" : "Delete"}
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
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                e.preventDefault();
                                setPromotingId(null);
                                setPromoteError(null);
                              }
                            }}
                            noValidate
                          >
                            <p className={styles.promoteHeading}>Schedule on itinerary</p>
                            {promoteError ? (
                              <Banner tone="danger" role="alert">
                                {promoteError}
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
                                disabled={promoteBusy}
                                onClick={() => {
                                  setPromotingId(null);
                                  setPromoteError(null);
                                }}
                              >
                                Cancel
                              </Button>
                              <Button
                                type="submit"
                                variant="fill"
                                disabled={promoteBusy}
                                data-idea-promote-confirm={idea.id}
                              >
                                <CheckIcon />
                                {promoteBusy ? "Adding…" : "Add to itinerary"}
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
