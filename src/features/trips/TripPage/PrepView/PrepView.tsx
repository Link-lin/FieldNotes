"use client";

import { useId, useMemo, useState } from "react";
import { CHECKLIST_CATEGORIES, type ChecklistCategory, type ChecklistItemDTO, type TripDetailDTO } from "@/shared/dto";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { Field } from "@/components/ui/Field/Field";
import { CheckIcon, EditIcon, PlusIcon, SparkleIcon, TrashIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import { useToast } from "@/components/ui/Toast/Toast";
import { outbox } from "@/lib/outbox-client";
import { api, markOwnWrite } from "@/lib/api";
import { cx } from "@/lib/cx";
import { focusById } from "@/lib/dom";
import { CHECKLIST_CATEGORY_LABEL } from "@/lib/format";
import { useBusyAction } from "@/lib/use-action";
import { reconcileAddedItem } from "../trip-page-state";
import { NEEDS_CONNECTION } from "@/lib/api";
import { useOnline } from "@/lib/connection";
import { useUnsent, WAITING } from "@/lib/unsent";
import styles from "./PrepView.module.css";

type Props = {
  trip: TripDetailDTO["trip"];
  items: ChecklistItemDTO[];
  canEdit: boolean;
  aiConfigured: boolean;
  onSuggestWithAi?: () => void;
  onChecklistChange: (updater: (prev: ChecklistItemDTO[]) => ChecklistItemDTO[]) => void;
  onScheduleRefresh: () => void;
};

type ItemDraft = { label: string; category: ChecklistCategory; note: string };

function ChecklistFields({
  draft,
  setDraft,
  labelId,
  catId,
  noteId,
  writeAttr,
  autoFocusLabel,
  labelPlaceholder,
}: {
  draft: ItemDraft;
  setDraft: (fn: (prev: ItemDraft) => ItemDraft) => void;
  labelId: string;
  catId: string;
  noteId?: string;
  writeAttr?: boolean;
  autoFocusLabel?: boolean;
  labelPlaceholder?: string;
}) {
  return (
    <>
      <div className={styles.addRow}>
        <Field label="Item" htmlFor={labelId} className={styles.labelField}>
          <input
            id={labelId}
            value={draft.label}
            onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
            placeholder={labelPlaceholder}
            maxLength={200}
            autoFocus={autoFocusLabel}
            data-prep-write={writeAttr ? "true" : undefined}
          />
        </Field>
        <Field label="Category" htmlFor={catId} className={styles.catField}>
          <select
            id={catId}
            value={draft.category}
            onChange={(e) => setDraft((d) => ({ ...d, category: e.target.value as ChecklistCategory }))}
            data-prep-write={writeAttr ? "true" : undefined}
          >
            {CHECKLIST_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {CHECKLIST_CATEGORY_LABEL[cat]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {noteId ? (
        <Field label="Note" htmlFor={noteId}>
          <input
            id={noteId}
            value={draft.note}
            onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
            maxLength={500}
          />
        </Field>
      ) : null}
    </>
  );
}

/** PREP-1, PREP-2, PREP-3: Trip packing & pre-trip checklist grouped by category. */
export function PrepView({
  trip,
  items,
  canEdit,
  aiConfigured,
  onSuggestWithAi,
  onChecklistChange,
  onScheduleRefresh,
}: Props) {
  const toast = useToast();
  const offline = !useOnline();
  const unsent = useUnsent();
  const idPrefix = useId();
  const fid = (name: string) => `${idPrefix}-${name}`;

  const [filter, setFilter] = useState<"all" | ChecklistCategory>("all");
  const [addDraft, setAddDraft] = useState<ItemDraft>({ label: "", category: "gear", note: "" });
  const addAct = useBusyAction();
  const editAct = useBusyAction();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<ItemDraft>({ label: "", category: "other", note: "" });

  const totalCount = items.length;
  const packedCount = items.filter((i) => i.packed).length;
  const progressRatio = totalCount > 0 ? packedCount / totalCount : 0;
  const progressPct = Math.round(progressRatio * 100);

  const countByCategory = useMemo(() => {
    const map = new Map<ChecklistCategory, number>();
    for (const item of items) map.set(item.category, (map.get(item.category) ?? 0) + 1);
    return map;
  }, [items]);

  const groups = useMemo(
    () =>
      (filter === "all" ? CHECKLIST_CATEGORIES : [filter])
        .map((category) => ({
          category,
          title: CHECKLIST_CATEGORY_LABEL[category],
          items: items.filter((i) => i.category === category),
        }))
        .filter((g) => g.items.length > 0),
    [items, filter],
  );

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!canEdit) return;
    const label = addDraft.label.trim();
    if (!label) {
      addAct.setError("Add a checklist item.");
      return document.getElementById(fid("label"))?.focus();
    }
    addAct.setError(null);
    const prevDraft = addDraft;
    const note = addDraft.note.trim() || null;
    const tempId = `opt-prep-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const nowIso = new Date().toISOString();
    const optimisticItem: ChecklistItemDTO = {
      id: tempId,
      category: addDraft.category,
      label,
      note,
      packed: false,
      source: "manual",
      sortOrder: (items.at(-1)?.sortOrder ?? items.length) + 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    onChecklistChange((prev) => [...prev, optimisticItem]);
    if (filter !== "all" && filter !== addDraft.category) setFilter("all");
    setAddDraft((d) => ({ ...d, label: "", note: "" }));
    focusById(fid("label"));
    markOwnWrite();

    const res = await api<{ items: ChecklistItemDTO[] }>("POST", `/api/trips/${trip.id}/checklist`, {
      label,
      category: prevDraft.category,
      note,
    });
    if (!res.ok || !res.data.items[0]) {
      const msg = res.ok ? "Couldn't add item." : res.message;
      onChecklistChange((prev) => prev.filter((c) => c.id !== tempId));
      setAddDraft(prevDraft);
      addAct.setError(msg);
      toast({ message: msg });
      return;
    }
    const created = res.data.items[0];
    onChecklistChange((prev) => reconcileAddedItem(prev, tempId, created));
    markOwnWrite();
    onScheduleRefresh();
  }

  async function togglePacked(item: ChecklistItemDTO) {
    if (!canEdit || item.id.startsWith("opt-prep-")) return;
    const packed = !item.packed;
    await outbox.add({
      tripId: trip.id,
      tripTitle: trip.title,
      label: `${packed ? "Tick" : "Untick"} "${item.label}"`,
      change: { kind: "tickPrep", itemId: item.id, packed },
    });
  }

  async function submitEdit(e: React.FormEvent, item: ChecklistItemDTO) {
    e.preventDefault();
    if (!canEdit || item.id.startsWith("opt-prep-")) return;
    const label = editDraft.label.trim();
    if (!label) return editAct.setError("Add a checklist item.");
    editAct.setError(null);
    const snapshot = item;
    const draftSnapshot = editDraft;
    const nextNote = editDraft.note.trim() || null;
    onChecklistChange((prev) =>
      prev.map((c) => (c.id === item.id ? { ...c, label, category: editDraft.category, note: nextNote } : c)),
    );
    setEditingId(null);
    markOwnWrite();

    const res = await api<ChecklistItemDTO>("PATCH", `/api/trips/${trip.id}/checklist/${item.id}`, {
      label,
      category: draftSnapshot.category,
      note: nextNote,
    });
    if (!res.ok) {
      onChecklistChange((prev) => prev.map((c) => (c.id === item.id ? snapshot : c)));
      setEditDraft(draftSnapshot);
      setEditingId(item.id);
      editAct.setError(res.message);
      toast({ message: res.message });
      return;
    }
    onChecklistChange((prev) => prev.map((c) => (c.id === item.id ? res.data : c)));
    markOwnWrite();
    onScheduleRefresh();
  }

  async function handleDelete(item: ChecklistItemDTO) {
    if (!canEdit || item.id.startsWith("opt-prep-")) return;
    const snapshotIndex = items.findIndex((c) => c.id === item.id);
    if (editingId === item.id) setEditingId(null);
    onChecklistChange((prev) => prev.filter((c) => c.id !== item.id));
    markOwnWrite();

    const res = await api<void>("DELETE", `/api/trips/${trip.id}/checklist/${item.id}`);
    if (!res.ok) {
      onChecklistChange((prev) => {
        if (prev.some((c) => c.id === item.id)) return prev;
        const next = [...prev];
        next.splice(Math.min(Math.max(0, snapshotIndex), next.length), 0, item);
        return next;
      });
      return toast({ message: res.message });
    }
    markOwnWrite();
    onScheduleRefresh();
  }

  return (
    <section className={styles.overview} id="prep" aria-labelledby="prep-title" data-prep-view>
      <div className={styles.intro}>
        <p className="mono">For this trip</p>
        <h2 id="prep-title" tabIndex={-1}>
          Prep
        </h2>
        <p className={styles.progressText} role="status" aria-live="polite" data-prep-progress>
          {totalCount > 0
            ? `${packedCount} of ${totalCount} packed`
            : "Track packing essentials and pre-trip tasks in one place."}
        </p>
        {totalCount > 0 ? (
          <div
            className={styles.progressTrack}
            role="progressbar"
            aria-label="Packing progress"
            aria-valuemin={0}
            aria-valuemax={totalCount}
            aria-valuenow={packedCount}
            aria-valuetext={`${packedCount} of ${totalCount} packed (${progressPct}%)`}
            data-complete={packedCount === totalCount ? "true" : undefined}
          >
            <div className={styles.progressFill} style={{ transform: `scaleX(${progressRatio})` }} />
          </div>
        ) : null}
        {canEdit && aiConfigured && onSuggestWithAi ? (
          <div className={styles.introActions}>
            <Button
              variant="outline"
              data-prep-write
              data-prep-ai
              disabled={offline}
              title={offline ? NEEDS_CONNECTION : undefined}
              onClick={onSuggestWithAi}
            >
              <SparkleIcon /> Suggest with AI
            </Button>
          </div>
        ) : null}
        {!canEdit ? (
          <p className="note">Read only. {trip.ownerName ?? "The owner"} and editors manage this checklist.</p>
        ) : null}
      </div>

      <div className={styles.content}>
        {canEdit ? (
          <Card className={styles.addCard}>
            <form className={styles.addForm} onSubmit={(e) => void handleAdd(e)} noValidate data-prep-add-form>
              {addAct.error ? (
                <Banner tone="danger" role="alert">
                  {addAct.error}
                </Banner>
              ) : null}
              <ChecklistFields
                draft={addDraft}
                setDraft={setAddDraft}
                labelId={fid("label")}
                catId={fid("category")}
                writeAttr
                labelPlaceholder="Passport, reef-safe sunscreen, eSIM…"
              />
              <div className={styles.addBottom}>
                <Field label="Note (optional)" htmlFor={fid("note")} className={styles.noteField}>
                  <input
                    id={fid("note")}
                    value={addDraft.note}
                    onChange={(e) => setAddDraft((d) => ({ ...d, note: e.target.value }))}
                    placeholder="Quantity, reminder, or where to pack it"
                    maxLength={500}
                    data-prep-write
                  />
                </Field>
                <Button
                  type="submit"
                  variant="fill"
                  disabled={addAct.busy || offline}
                  data-prep-write
                  data-prep-add-submit
                >
                  <PlusIcon />
                  {addAct.busy ? "Adding…" : "Add item"}
                </Button>
              </div>
            </form>
          </Card>
        ) : null}

        {totalCount > 0 ? (
          <div className={styles.filters} role="group" aria-label="Filter checklist by category" data-prep-filters>
            {(["all", ...CHECKLIST_CATEGORIES] as const).map((cat) => {
              const count = cat === "all" ? totalCount : (countByCategory.get(cat) ?? 0);
              return (
                <button
                  key={cat}
                  type="button"
                  className={styles.filterPill}
                  aria-pressed={filter === cat}
                  data-active={filter === cat ? "true" : undefined}
                  onClick={() => setFilter(cat)}
                >
                  {cat === "all" ? "All" : CHECKLIST_CATEGORY_LABEL[cat]}
                  {count > 0 ? <span className={styles.pillCount}>{count}</span> : null}
                </button>
              );
            })}
          </div>
        ) : null}

        {totalCount === 0 ? (
          <Card className={styles.emptyCard}>
            <p className="note">
              No checklist items yet.
              {canEdit
                ? aiConfigured
                  ? " Add an item above, or ask the AI Planner to suggest a packing list for this trip."
                  : " Add your first document, clothing, or pre-trip item above."
                : ""}
            </p>
          </Card>
        ) : groups.length === 0 ? (
          <Card className={styles.emptyCard}>
            <p className="note">No items in {CHECKLIST_CATEGORY_LABEL[filter as ChecklistCategory]} yet.</p>
          </Card>
        ) : (
          <div className={styles.groups}>
            {groups.map((group) => {
              const done = group.items.filter((i) => i.packed).length;
              return (
                <section
                  key={group.category}
                  className={styles.group}
                  aria-labelledby={`prep-cat-${group.category}`}
                  data-prep-category={group.category}
                >
                  <div className={styles.groupHead}>
                    <h3 id={`prep-cat-${group.category}`}>{group.title}</h3>
                    <span className="mono">
                      {done}/{group.items.length}
                    </span>
                  </div>
                  <Card className={styles.groupCard}>
                    <ul className={styles.list}>
                      {group.items.map((item) => {
                        const isEditing = editingId === item.id;
                        // Ticking works without a connection; the rest of the list is edited online.
                        const isTemp = item.id.startsWith("opt-prep-");
                        const locked = isTemp || offline;
                        const checkId = fid(`check-${item.id}`);
                        return (
                          <li
                            key={item.id}
                            className={styles.row}
                            data-packed={item.packed ? "true" : undefined}
                            data-checklist-item={item.id}
                          >
                            {isEditing ? (
                              <form
                                className={styles.editForm}
                                onSubmit={(e) => void submitEdit(e, item)}
                                onKeyDown={(e) => {
                                  if (e.key === "Escape") {
                                    e.preventDefault();
                                    setEditingId(null);
                                    editAct.setError(null);
                                  }
                                }}
                                noValidate
                              >
                                {editAct.error ? (
                                  <Banner tone="danger" role="alert">
                                    {editAct.error}
                                  </Banner>
                                ) : null}
                                <ChecklistFields
                                  draft={editDraft}
                                  setDraft={setEditDraft}
                                  labelId={fid(`edit-label-${item.id}`)}
                                  catId={fid(`edit-cat-${item.id}`)}
                                  noteId={fid(`edit-note-${item.id}`)}
                                  autoFocusLabel
                                />
                                <div className={styles.editActions}>
                                  <Button
                                    type="button"
                                    variant="quiet"
                                    disabled={editAct.busy}
                                    onClick={() => {
                                      setEditingId(null);
                                      editAct.setError(null);
                                    }}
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
                              <div className={styles.rowInner}>
                                <div className={styles.checkWrap}>
                                  <input
                                    id={checkId}
                                    type="checkbox"
                                    checked={item.packed}
                                    disabled={!canEdit || isTemp}
                                    onChange={() => void togglePacked(item)}
                                    data-prep-write={canEdit ? "true" : undefined}
                                    data-checklist-toggle={item.id}
                                  />
                                  <label htmlFor={checkId} className={styles.itemLabel}>
                                    <span className="cluster-sm">
                                      <span className={cx(styles.labelText, item.packed && styles.labelDone)}>
                                        {item.label}
                                      </span>
                                      {item.source === "ai" ? <Tag tone="soft">AI</Tag> : null}
                                      {unsent.held.has(item.id) ? <Tag tone="plain">{WAITING}</Tag> : null}
                                    </span>
                                    {item.note ? <span className={styles.itemNote}>{item.note}</span> : null}
                                  </label>
                                </div>
                                {canEdit ? (
                                  <div className={styles.rowActions}>
                                    <Button
                                      variant="quiet"
                                      className={styles.iconBtn}
                                      disabled={locked}
                                      title={offline ? NEEDS_CONNECTION : undefined}
                                      onClick={() => {
                                        editAct.setError(null);
                                        setEditingId(item.id);
                                        setEditDraft({
                                          label: item.label,
                                          category: item.category,
                                          note: item.note ?? "",
                                        });
                                      }}
                                      aria-label={`Edit ${item.label}`}
                                      data-prep-write
                                    >
                                      <EditIcon />
                                    </Button>
                                    <Button
                                      variant="quiet"
                                      className={styles.iconBtn}
                                      disabled={locked}
                                      title={offline ? NEEDS_CONNECTION : undefined}
                                      onClick={() => void handleDelete(item)}
                                      aria-label={`Delete ${item.label}`}
                                      data-prep-write
                                    >
                                      <TrashIcon />
                                    </Button>
                                  </div>
                                ) : null}
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </Card>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
