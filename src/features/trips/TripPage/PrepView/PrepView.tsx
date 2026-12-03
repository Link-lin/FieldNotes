"use client";

import { useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CHECKLIST_CATEGORIES, type ChecklistCategory, type ChecklistItemDTO, type TripDetailDTO } from "@/shared/dto";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { Field } from "@/components/ui/Field/Field";
import { CheckIcon, EditIcon, PlusIcon, SparkleIcon, TrashIcon } from "@/components/ui/Icon/icons";
import { Tag } from "@/components/ui/Tag/Tag";
import { useToast } from "@/components/ui/Toast/Toast";
import { api } from "@/lib/api";
import { cx } from "@/lib/cx";
import { CHECKLIST_CATEGORY_LABEL } from "@/lib/format";
import styles from "./PrepView.module.css";

type Props = {
  trip: TripDetailDTO["trip"];
  items: ChecklistItemDTO[];
  canEdit: boolean;
  aiConfigured: boolean;
  onSuggestWithAi?: () => void;
};

type CategoryFilter = "all" | ChecklistCategory;

type EditDraft = {
  label: string;
  category: ChecklistCategory;
  note: string;
};

/**
 * PREP-1, PREP-2, PREP-3: Trip packing & pre-trip checklist grouped by category with a progress header,
 * category filter pills, quick-add form, instant checkbox toggles, AI suggestion trigger, inline edit/delete,
 * and viewer read-only mode.
 */
export function PrepView({ trip, items, canEdit, aiConfigured, onSuggestWithAi }: Props) {
  const router = useRouter();
  const toast = useToast();
  const idPrefix = useId();

  const [filter, setFilter] = useState<CategoryFilter>("all");
  // Optimistic packed overrides keyed by itemId while PATCH is in flight.
  const [optimisticPacked, setOptimisticPacked] = useState<Record<string, boolean>>({});

  // Quick-add form
  const [label, setLabel] = useState("");
  const [category, setCategory] = useState<ChecklistCategory>("gear");
  const [note, setNote] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<EditDraft>({ label: "", category: "other", note: "" });
  const [editError, setEditError] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);

  // Delete busy state
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fid = (name: string) => `${idPrefix}-${name}`;

  const effectiveItems = useMemo(
    () => items.map((item) => (item.id in optimisticPacked ? { ...item, packed: optimisticPacked[item.id]! } : item)),
    [items, optimisticPacked],
  );

  const totalCount = effectiveItems.length;
  const packedCount = effectiveItems.filter((i) => i.packed).length;
  const progressPct = totalCount > 0 ? Math.round((packedCount / totalCount) * 100) : 0;

  const countByCategory = useMemo(() => {
    const map = new Map<ChecklistCategory, { total: number; packed: number }>();
    for (const cat of CHECKLIST_CATEGORIES) map.set(cat, { total: 0, packed: 0 });
    for (const item of effectiveItems) {
      const entry = map.get(item.category);
      if (entry) {
        entry.total += 1;
        if (item.packed) entry.packed += 1;
      }
    }
    return map;
  }, [effectiveItems]);

  const groups = useMemo(() => {
    const cats = filter === "all" ? CHECKLIST_CATEGORIES : [filter];
    return cats
      .map((cat) => ({
        category: cat,
        title: CHECKLIST_CATEGORY_LABEL[cat],
        items: effectiveItems.filter((i) => i.category === cat),
      }))
      .filter((g) => g.items.length > 0);
  }, [effectiveItems, filter]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!canEdit || adding) return;
    setAddError(null);

    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setAddError("Add a checklist item.");
      document.getElementById(fid("label"))?.focus();
      return;
    }

    setAdding(true);
    const res = await api<{ items: ChecklistItemDTO[] }>("POST", `/api/trips/${trip.id}/checklist`, {
      label: trimmedLabel,
      category,
      note: note.trim() || null,
    });
    setAdding(false);

    if (!res.ok) {
      setAddError(res.fields[0]?.message ?? res.message);
      return;
    }

    setLabel("");
    setNote("");
    if (filter !== "all" && filter !== category) setFilter("all");
    router.refresh();
    requestAnimationFrame(() => document.getElementById(fid("label"))?.focus());
  }

  async function togglePacked(item: ChecklistItemDTO) {
    if (!canEdit) return;
    const next = !item.packed;
    setOptimisticPacked((prev) => ({ ...prev, [item.id]: next }));
    const res = await api<ChecklistItemDTO>("PATCH", `/api/trips/${trip.id}/checklist/${item.id}`, { packed: next });
    setOptimisticPacked((prev) => {
      const copy = { ...prev };
      delete copy[item.id];
      return copy;
    });
    if (!res.ok) {
      toast({ message: res.message });
      return;
    }
    router.refresh();
  }

  function startEdit(item: ChecklistItemDTO) {
    setEditError(null);
    setEditingId(item.id);
    setEditDraft({
      label: item.label,
      category: item.category,
      note: item.note ?? "",
    });
  }

  async function submitEdit(e: React.FormEvent, item: ChecklistItemDTO) {
    e.preventDefault();
    if (!canEdit || editBusy) return;
    setEditError(null);

    const trimmed = editDraft.label.trim();
    if (!trimmed) {
      setEditError("Add a checklist item.");
      return;
    }

    setEditBusy(true);
    const res = await api<ChecklistItemDTO>("PATCH", `/api/trips/${trip.id}/checklist/${item.id}`, {
      label: trimmed,
      category: editDraft.category,
      note: editDraft.note.trim() || null,
    });
    setEditBusy(false);

    if (!res.ok) {
      setEditError(res.fields[0]?.message ?? res.message);
      return;
    }

    setEditingId(null);
    router.refresh();
  }

  async function handleDelete(item: ChecklistItemDTO) {
    if (!canEdit || deletingId) return;
    setDeletingId(item.id);
    const res = await api<void>("DELETE", `/api/trips/${trip.id}/checklist/${item.id}`);
    setDeletingId(null);
    if (!res.ok) {
      toast({ message: res.message });
      return;
    }
    if (editingId === item.id) setEditingId(null);
    router.refresh();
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
            <div className={styles.progressFill} style={{ width: `${progressPct}%` }} />
          </div>
        ) : null}
        {canEdit && aiConfigured && onSuggestWithAi ? (
          <div className={styles.introActions}>
            <Button variant="outline" data-prep-write data-prep-ai onClick={onSuggestWithAi}>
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
              {addError ? (
                <Banner tone="danger" role="alert">
                  {addError}
                </Banner>
              ) : null}
              <div className={styles.addRow}>
                <Field label="Item" htmlFor={fid("label")} className={styles.labelField}>
                  <input
                    id={fid("label")}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="Passport, reef-safe sunscreen, eSIM…"
                    maxLength={200}
                    data-prep-write
                  />
                </Field>
                <Field label="Category" htmlFor={fid("category")} className={styles.catField}>
                  <select
                    id={fid("category")}
                    value={category}
                    onChange={(e) => setCategory(e.target.value as ChecklistCategory)}
                    data-prep-write
                  >
                    {CHECKLIST_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {CHECKLIST_CATEGORY_LABEL[cat]}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
              <div className={styles.addBottom}>
                <Field label="Note (optional)" htmlFor={fid("note")} className={styles.noteField}>
                  <input
                    id={fid("note")}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Quantity, reminder, or where to pack it"
                    maxLength={500}
                    data-prep-write
                  />
                </Field>
                <Button type="submit" variant="fill" disabled={adding} data-prep-write data-prep-add-submit>
                  <PlusIcon />
                  {adding ? "Adding…" : "Add item"}
                </Button>
              </div>
            </form>
          </Card>
        ) : null}

        {totalCount > 0 ? (
          <div className={styles.filters} role="group" aria-label="Filter checklist by category" data-prep-filters>
            <button
              type="button"
              className={styles.filterPill}
              aria-pressed={filter === "all"}
              data-active={filter === "all" ? "true" : undefined}
              onClick={() => setFilter("all")}
            >
              All <span className={styles.pillCount}>{totalCount}</span>
            </button>
            {CHECKLIST_CATEGORIES.map((cat) => {
              const c = countByCategory.get(cat)?.total ?? 0;
              return (
                <button
                  key={cat}
                  type="button"
                  className={styles.filterPill}
                  aria-pressed={filter === cat}
                  data-active={filter === cat ? "true" : undefined}
                  onClick={() => setFilter(cat)}
                >
                  {CHECKLIST_CATEGORY_LABEL[cat]}
                  {c > 0 ? <span className={styles.pillCount}>{c}</span> : null}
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
                        const isDeleting = deletingId === item.id;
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
                                <div className={styles.addRow}>
                                  <Field
                                    label="Item"
                                    htmlFor={fid(`edit-label-${item.id}`)}
                                    className={styles.labelField}
                                  >
                                    <input
                                      id={fid(`edit-label-${item.id}`)}
                                      value={editDraft.label}
                                      onChange={(e) => setEditDraft((d) => ({ ...d, label: e.target.value }))}
                                      maxLength={200}
                                      autoFocus
                                    />
                                  </Field>
                                  <Field
                                    label="Category"
                                    htmlFor={fid(`edit-cat-${item.id}`)}
                                    className={styles.catField}
                                  >
                                    <select
                                      id={fid(`edit-cat-${item.id}`)}
                                      value={editDraft.category}
                                      onChange={(e) =>
                                        setEditDraft((d) => ({ ...d, category: e.target.value as ChecklistCategory }))
                                      }
                                    >
                                      {CHECKLIST_CATEGORIES.map((cat) => (
                                        <option key={cat} value={cat}>
                                          {CHECKLIST_CATEGORY_LABEL[cat]}
                                        </option>
                                      ))}
                                    </select>
                                  </Field>
                                </div>
                                <Field label="Note" htmlFor={fid(`edit-note-${item.id}`)}>
                                  <input
                                    id={fid(`edit-note-${item.id}`)}
                                    value={editDraft.note}
                                    onChange={(e) => setEditDraft((d) => ({ ...d, note: e.target.value }))}
                                    maxLength={500}
                                  />
                                </Field>
                                <div className={styles.editActions}>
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
                              <div className={styles.rowInner}>
                                <div className={styles.checkWrap}>
                                  <input
                                    id={checkId}
                                    type="checkbox"
                                    checked={item.packed}
                                    disabled={!canEdit}
                                    onChange={() => void togglePacked(item)}
                                    data-prep-write={canEdit ? "true" : undefined}
                                    data-checklist-toggle={item.id}
                                  />
                                  <label htmlFor={checkId} className={styles.itemLabel}>
                                    <span className={styles.labelLine}>
                                      <span className={cx(styles.labelText, item.packed && styles.labelDone)}>
                                        {item.label}
                                      </span>
                                      {item.source === "ai" ? <Tag tone="soft">AI</Tag> : null}
                                    </span>
                                    {item.note ? <span className={styles.itemNote}>{item.note}</span> : null}
                                  </label>
                                </div>
                                {canEdit ? (
                                  <div className={styles.rowActions}>
                                    <Button
                                      variant="quiet"
                                      className={styles.iconBtn}
                                      disabled={isDeleting}
                                      onClick={() => startEdit(item)}
                                      aria-label={`Edit ${item.label}`}
                                      data-prep-write
                                    >
                                      <EditIcon />
                                    </Button>
                                    <Button
                                      variant="quiet"
                                      className={styles.iconBtn}
                                      disabled={isDeleting}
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
