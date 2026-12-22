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
import { Button } from "@/components/ui/Button/Button";
import { Field } from "@/components/ui/Field/Field";
import { CheckIcon, EditIcon, SparkleIcon, StarIcon, TrashIcon } from "@/components/ui/Icon/icons";
import { KebabMenu } from "@/components/ui/Menu/Menu";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { SegmentedControl } from "@/components/ui/SegmentedControl/SegmentedControl";
import { Tag } from "@/components/ui/Tag/Tag";
import { useToast } from "@/components/ui/Toast/Toast";
import { newDeviceId } from "@/lib/device-id";
import { outbox } from "@/lib/outbox-client";
import { promotedItem } from "@/lib/outbox-view";
import { api, markOwnWrite } from "@/lib/api";
import { cx } from "@/lib/cx";
import { focusById } from "@/lib/dom";
import { fmtDay, plural, TYPE_LABEL } from "@/lib/format";
import { useOnline } from "@/lib/connection";
import { useBusyAction } from "@/lib/use-action";
import { NEEDS_CONNECTION } from "@/lib/api";
import { useUnsent, WAITING } from "@/lib/unsent";
import { EmptyView, RowList, ViewHead, viewStyles } from "../ViewParts/ViewParts";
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

function IdeaDetailFields({
  draft,
  setDraft,
  fid,
  prefix,
  recentCurrencies,
  currencyLabel,
  writeAttr,
  middleSlot,
}: {
  draft: IdeaDraft;
  setDraft: (fn: (prev: IdeaDraft) => IdeaDraft) => void;
  fid: (name: string) => string;
  prefix: string;
  recentCurrencies: string[];
  currencyLabel: string;
  writeAttr?: boolean;
  middleSlot?: React.ReactNode;
}) {
  const dw = writeAttr ? { "data-idea-write": true } : {};
  return (
    <>
      <div className={styles.rowTwo}>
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
        <Field label="Place" htmlFor={fid(`${prefix}location`)}>
          <input
            id={fid(`${prefix}location`)}
            value={draft.location}
            onChange={(e) => setDraft((d) => ({ ...d, location: e.target.value }))}
            placeholder={prefix ? undefined : "Neighborhood or address"}
            maxLength={500}
            {...dw}
          />
        </Field>
      </div>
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
      {middleSlot}
      <Field label="Notes" htmlFor={fid(`${prefix}notes`)}>
        <textarea
          id={fid(`${prefix}notes`)}
          rows={2}
          value={draft.notes}
          onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))}
          placeholder={prefix ? undefined : "Why it's worth considering, opening hours, tips…"}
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
  const unsent = useUnsent();
  const tripDates = useMemo(() => dateRange(trip.startDate, trip.endDate), [trip.startDate, trip.endDate]);

  // A day added while the trip is under way is most likely meant for today.
  const firstDay = (tripDates.includes(trip.today) ? trip.today : tripDates[0]) ?? "";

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
  const [more, setMore] = useState(false);
  const addAct = useBusyAction();
  const promoteAct = useBusyAction();
  const editAct = useBusyAction();

  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [promoteDraft, setPromoteDraft] = useState<PromoteDraft>({
    localDate: firstDay,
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

  /** Puts focus on a field that may be folded away under "More fields". */
  function showField(name: string) {
    setMore(true);
    focusById(fid(name));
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
      if (focusTarget) showField(focusTarget);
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
      return showField("link");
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
    const idea = {
      id: newDeviceId(),
      type: addDraft.type,
      title: effectiveTitle,
      location: effectiveLocation || null,
      notes: addDraft.notes.trim() || null,
      links: effectiveLinks,
      estimatedPrice: trimmedAmount ? { amount: trimmedAmount, currency: addDraft.currency } : null,
    };

    setAddDraft((d) => ({ ...emptyDraft(d.currency), type: d.type }));
    setLinks([]);
    setLinkDraft("");
    focusById(fid("title"));

    const r = await outbox.add(
      { tripId: trip.id, tripTitle: trip.title, label: `Save idea "${idea.title}"`, change: { kind: "addIdea", idea } },
      { wait: true },
    );
    if (r.state === "rejected") {
      setAddDraft(prevDraft);
      setLinks(prevLinks);
      setLinkDraft(prevLinkDraft);
      addAct.setError(r.message);
      return;
    }
    const message =
      r.state === "saved" ? `Saved "${idea.title}" to Ideas.` : `"${idea.title}" is waiting to be sent to Ideas.`;
    toast({ message, quiet: true });
  }

  async function submitPromote(e: React.FormEvent, idea: TripIdeaDTO) {
    e.preventDefault();
    if (!canEdit) return;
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

    const draftSnapshot = promoteDraft;
    setPromotingId(null);
    const body = {
      id: newDeviceId(),
      localDate: draftSnapshot.localDate || null,
      localTime: draftSnapshot.localDate && draftSnapshot.localTime ? draftSnapshot.localTime : null,
      durationMinutes,
      bookingStatus: draftSnapshot.bookingStatus,
    };
    const change = { kind: "promote" as const, ideaId: idea.id, body, idea };
    const r = await outbox.add(
      { tripId: trip.id, tripTitle: trip.title, label: `Add "${idea.title}" to the plan`, change },
      { wait: true },
    );
    if (r.state === "rejected") {
      setPromoteDraft(draftSnapshot);
      setPromotingId(idea.id);
      promoteAct.setError(r.message);
      return;
    }
    onPromoted(r.state === "saved" ? (r.data as { item: PlanItemDTO }).item : promotedItem(change, trip.timeZone));
  }

  async function submitEdit(e: React.FormEvent, idea: TripIdeaDTO) {
    e.preventDefault();
    if (!canEdit || unsent.ids.has(idea.id)) return;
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
    if (!canEdit || unsent.ids.has(idea.id)) return;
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
    if (!canEdit || offline || unsent.ids.has(idea.id) || starringIds[idea.id]) return;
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

  const brainstorm =
    canEdit && aiConfigured && onBrainstormWithAi ? (
      <Button
        data-idea-write
        data-ideas-ai
        disabled={offline}
        title={offline ? NEEDS_CONNECTION : undefined}
        onClick={onBrainstormWithAi}
      >
        <SparkleIcon /> Brainstorm with AI
      </Button>
    ) : null;

  const sort =
    ideas.length > 2 ? (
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
    ) : null;

  const addButton = (
    <Button type="submit" variant="fill" disabled={addAct.busy} data-idea-write data-idea-add-submit>
      {addAct.busy ? "Saving…" : "Add"}
    </Button>
  );

  return (
    <section className={viewStyles.view} id="ideas" aria-labelledby="ideas-title" data-ideas-view>
      <ViewHead id="ideas-title" title="Ideas">
        {ideas.length > 0 ? brainstorm : null}
      </ViewHead>
      {!canEdit ? <p className="note">Read only. {trip.ownerName ?? "The owner"} and editors manage ideas.</p> : null}

      {canEdit ? (
        <form className={viewStyles.form} onSubmit={(e) => void handleAdd(e)} noValidate data-idea-add-form>
          {addAct.error ? (
            <Banner tone="danger" role="alert">
              {addAct.error}
            </Banner>
          ) : null}
          <div className={viewStyles.quick}>
            <Field label="Title" hideLabel htmlFor={fid("title")} className={viewStyles.quickMain}>
              <input
                id={fid("title")}
                value={addDraft.title}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData("text");
                  if (pasted && applyPastedUrl(pasted, !addDraft.title.trim())) e.preventDefault();
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  if (/^https?:\/\/\S+$/i.test(val.trim()) && applyPastedUrl(val, true)) return;
                  setAddDraft((d) => ({ ...d, title: val }));
                }}
                placeholder="Add an idea, or paste a map link"
                maxLength={200}
                data-idea-write
              />
            </Field>
            {more ? null : addButton}
          </div>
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
          <div className={viewStyles.line}>
            <Button variant="link" className={viewStyles.more} aria-expanded={more} onClick={() => setMore(!more)}>
              {more ? "Fewer fields" : "More fields"}
            </Button>
            {sort}
          </div>
          {more ? (
            <>
              <IdeaDetailFields
                draft={addDraft}
                setDraft={setAddDraft}
                fid={fid}
                prefix=""
                recentCurrencies={recentCurrencies}
                currencyLabel="Idea estimate currency"
                writeAttr
                middleSlot={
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
                      {linkDraft.trim() ? <Button onClick={handleLinkDraftAdd}>Attach link</Button> : null}
                    </div>
                  </Field>
                }
              />
              <div className={viewStyles.actions}>{addButton}</div>
            </>
          ) : null}
        </form>
      ) : null}

      {!canEdit && sort ? <div className={viewStyles.line}>{sort}</div> : null}

      {orderedIdeas.length === 0 ? (
        <EmptyView action={brainstorm}>
          Places you might go: restaurants, sights and rainy-day backups. None of them is on a day until you add it.
        </EmptyView>
      ) : (
        <RowList>
          {orderedIdeas.map((idea) => {
            const isPromoting = promotingId === idea.id;
            const isEditing = editingId === idea.id;
            // Editing, starring and deleting need the server to have it; adding it to the plan waits its turn.
            const isTemp = unsent.ids.has(idea.id);
            const locked = isTemp || offline;
            const facts = [
              TYPE_LABEL[idea.type],
              idea.location,
              idea.estimatedPrice
                ? `${formatMoney(idea.estimatedPrice.amount, idea.estimatedPrice.currency)} est.`
                : null,
              idea.source === "ai" ? "AI" : null,
            ].filter(Boolean);
            return (
              <li key={idea.id} className={cx(viewStyles.row, styles.idea)} data-idea-card={idea.id}>
                {isEditing ? (
                  <form
                    className={cx(styles.full, viewStyles.form)}
                    onSubmit={(e) => void submitEdit(e, idea)}
                    onKeyDown={onEscClose("edit")}
                    noValidate
                  >
                    {editAct.error ? (
                      <Banner tone="danger" role="alert">
                        {editAct.error}
                      </Banner>
                    ) : null}
                    <Field label="Title" htmlFor={fid(`edit-${idea.id}-title`)}>
                      <input
                        id={fid(`edit-${idea.id}-title`)}
                        value={editDraft.title}
                        onChange={(e) => setEditDraft((d) => ({ ...d, title: e.target.value }))}
                        maxLength={200}
                        autoFocus
                      />
                    </Field>
                    <IdeaDetailFields
                      draft={editDraft}
                      setDraft={setEditDraft}
                      fid={fid}
                      prefix={`edit-${idea.id}-`}
                      recentCurrencies={recentCurrencies}
                      currencyLabel="Edit idea estimate currency"
                    />
                    <div className={viewStyles.actions}>
                      <Button variant="quiet" disabled={editAct.busy} onClick={() => closeInline("edit")}>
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
                    <div className={cx(viewStyles.main, styles.main)}>
                      <h3 className={viewStyles.title}>{idea.title}</h3>
                      <p className={viewStyles.sub}>{facts.join(" · ")}</p>
                      {unsent.held.has(idea.id) ? (
                        <p className="cluster-sm">
                          <Tag tone="plain">{WAITING}</Tag>
                        </p>
                      ) : null}
                      {idea.notes ? <p className={styles.notes}>{idea.notes}</p> : null}
                    </div>
                    {canEdit ? (
                      <>
                        <button
                          type="button"
                          className={cx(styles.starBtn, styles.star)}
                          aria-pressed={idea.starredByMe}
                          aria-label={`${idea.starredByMe ? "Remove star from" : "Star"} ${idea.title} (${plural(idea.starCount, "star")})`}
                          aria-busy={Boolean(starringIds[idea.id]) || undefined}
                          disabled={locked}
                          onClick={() => void handleToggleStar(idea)}
                          data-idea-write
                          data-idea-star-btn={idea.id}
                        >
                          <StarIcon filled={idea.starredByMe} />
                          {idea.starCount > 0 ? <span className={styles.starCount}>{idea.starCount}</span> : null}
                        </button>
                        <div className={styles.menu}>
                          <KebabMenu
                            label={`More for ${idea.title}`}
                            data-idea-write
                            data-idea-menu={idea.id}
                            actions={[
                              {
                                label: "Edit",
                                icon: <EditIcon />,
                                disabled: locked,
                                title: offline ? NEEDS_CONNECTION : undefined,
                                onClick: () => {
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
                                },
                              },
                              {
                                label: "Delete",
                                icon: <TrashIcon />,
                                danger: true,
                                disabled: locked,
                                title: offline ? NEEDS_CONNECTION : undefined,
                                onClick: () => void handleDelete(idea),
                              },
                            ]}
                          />
                        </div>
                        <Button
                          variant={isPromoting ? "quiet" : "outline"}
                          className={styles.add}
                          disabled={promoteAct.busy}
                          onClick={() => {
                            if (isPromoting) return setPromotingId(null);
                            setEditingId(null);
                            editAct.setError(null);
                            promoteAct.setError(null);
                            setPromotingId(idea.id);
                            setPromoteDraft({
                              localDate: firstDay,
                              localTime: "",
                              durationMinutes: "",
                              bookingStatus: "not_required",
                            });
                          }}
                          data-idea-write
                          data-idea-promote-btn={idea.id}
                        >
                          {isPromoting ? "Close" : "Add to a day"}
                        </Button>
                      </>
                    ) : idea.starCount > 0 ? (
                      <span className={cx(styles.starPill, styles.star)} data-idea-star-pill={idea.id}>
                        <StarIcon filled />
                        <span className={styles.starCount}>{idea.starCount}</span>
                        <span className="visually-hidden"> {plural(idea.starCount, "star")}</span>
                      </span>
                    ) : null}
                    {idea.links.length > 0 ? (
                      <p className={styles.links}>
                        {idea.links.map((l, idx) => {
                          const provider = providerLabel(l.url);
                          return (
                            <a key={idx} href={l.url} target="_blank" rel="noopener noreferrer">
                              {!provider || provider === l.label ? l.label : `${l.label} · ${provider}`} ↗
                            </a>
                          );
                        })}
                      </p>
                    ) : null}
                    {isPromoting ? (
                      <form
                        className={cx(styles.full, styles.promoteBox)}
                        role="region"
                        aria-label={`Add ${idea.title} to a day`}
                        data-idea-promote-form={idea.id}
                        onSubmit={(e) => void submitPromote(e, idea)}
                        onKeyDown={onEscClose("promote")}
                        noValidate
                      >
                        <p className={styles.promoteHeading}>Add to a day</p>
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
                        <div className={viewStyles.actions}>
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
                            {promoteAct.busy ? "Adding…" : "Add"}
                          </Button>
                        </div>
                      </form>
                    ) : null}
                  </>
                )}
              </li>
            );
          })}
        </RowList>
      )}
    </section>
  );
}
