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
import { focusById } from "@/lib/dom";
import { CHECKLIST_CATEGORY_LABEL } from "@/lib/format";
import { useBusyAction } from "@/lib/use-action";
import styles from "./PrepView.module.css";

type Props = {
  trip: TripDetailDTO["trip"];
  items: ChecklistItemDTO[];
  canEdit: boolean;
  aiConfigured: boolean;
  onSuggestWithAi?: () => void;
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
export function PrepView({ trip, items, canEdit, aiConfigured, onSuggestWithAi }: Props) {
  const router = useRouter();
  const toast = useToast();
  const idPrefix = useId();
  const fid = (name: string) => `${idPrefix}-${name}`;

  const [filter, setFilter] = useState<"all" | ChecklistCategory>("all");
  const [optimisticPacked, setOptimisticPacked] = useState<Record<string, boolean>>({});
  const [addDraft, setAddDraft] = useState<ItemDraft>({ label: "", category: "gear", note: "" });
  const addAct = useBusyAction();
  const editAct = useBusyAction();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<ItemDraft>({ label: "", category: "other", note: "" });
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const effectiveItems = useMemo(
    () => items.map((item) => (item.id in optimisticPacked ? { ...item, packed: optimisticPacked[item.id]! } : item)),
    [items, optimisticPacked],
  );
  const totalCount = effectiveItems.length;
  const packedCount = effectiveItems.filter((i) => i.packed).length;
  const progressPct = totalCount > 0 ? Math.round((packedCount / totalCount) * 100) : 0;

  const countByCategory = useMemo(() => {
    const map = new Map<ChecklistCategory, number>();
    for (const item of effectiveItems) map.set(item.category, (map.get(item.category) ?? 0) + 1);
    return map;
  }, [effectiveItems]);

  const groups = useMemo(
    () =>
      (filter === "all" ? CHECKLIST_CATEGORIES : [filter])
        .map((category) => ({
          category,
          title: CHECKLIST_CATEGORY_LABEL[category],
          items: effectiveItems.filter((i) => i.category === category),
        }))
        .filter((g) => g.items.length > 0),
    [effectiveItems, filter],
  );

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!canEdit || addAct.busy) return;
    const label = addDraft.label.trim();
    if (!label) {
      addAct.setError("Add a checklist item.");
      return document.getElementById(fid("label"))?.focus();
    }
    const created = await addAct.run(() =>
      api<{ items: ChecklistItemDTO[] }>("POST", `/api/trips/${trip.id}/checklist`, {
        label,
        category: addDraft.category,
        note: addDraft.note.trim() || null,
      }),
    );
    if (!created) return;
    if (filter !== "all" && filter !== addDraft.category) setFilter("all");
    setAddDraft((d) => ({ ...d, label: "", note: "" }));
    router.refresh();
    focusById(fid("label"));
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
    if (!res.ok) return toast({ message: res.message });
    router.refresh();
  }

  async function submitEdit(e: React.FormEvent, item: ChecklistItemDTO) {
    e.preventDefault();
    if (!canEdit || editAct.busy) return;
    const label = editDraft.label.trim();
    if (!label) return editAct.setError("Add a checklist item.");
    const saved = await editAct.run(() =>
      api<ChecklistItemDTO>("PATCH", `/api/trips/${trip.id}/checklist/${item.id}`, {
        label,
        category: editDraft.category,
        note: editDraft.note.trim() || null,
      }),
    );
    if (!saved) return;
    setEditingId(null);
    router.refresh();
  }

  async function handleDelete(item: ChecklistItemDTO) {
    if (!canEdit || deletingId) return;
    setDeletingId(item.id);
    const res = await api<void>("DELETE", `/api/trips/${trip.id}/checklist/${item.id}`);
    setDeletingId(null);
    if (!res.ok) return toast({ message: res.message });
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
                <Button type="submit" variant="fill" disabled={addAct.busy} data-prep-write data-prep-add-submit>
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
