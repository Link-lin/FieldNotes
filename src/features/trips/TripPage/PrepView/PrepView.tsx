"use client";

import { useId, useMemo, useState } from "react";
import { CHECKLIST_CATEGORIES, type ChecklistCategory, type ChecklistItemDTO, type TripDetailDTO } from "@/shared/dto";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button } from "@/components/ui/Button/Button";
import { Field } from "@/components/ui/Field/Field";
import { CheckIcon, EditIcon, SparkleIcon, TrashIcon } from "@/components/ui/Icon/icons";
import { KebabMenu } from "@/components/ui/Menu/Menu";
import { Tabs } from "@/components/ui/Tabs/Tabs";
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
import { EmptyView, RowList, ViewHead, viewStyles } from "../ViewParts/ViewParts";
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

function CategorySelect({
  id,
  value,
  onChange,
  writeAttr,
}: {
  id: string;
  value: ChecklistCategory;
  onChange: (category: ChecklistCategory) => void;
  writeAttr?: boolean;
}) {
  return (
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value as ChecklistCategory)}
      data-prep-write={writeAttr ? "true" : undefined}
    >
      {CHECKLIST_CATEGORIES.map((cat) => (
        <option key={cat} value={cat}>
          {CHECKLIST_CATEGORY_LABEL[cat]}
        </option>
      ))}
    </select>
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

  const [chosen, setFilter] = useState<"all" | ChecklistCategory>("all");
  const [more, setMore] = useState(false);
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

  // A filter whose last item goes is no longer offered.
  const filter = chosen !== "all" && !countByCategory.has(chosen) ? "all" : chosen;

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
    if (chosen !== "all" && chosen !== addDraft.category) setFilter("all");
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

  const suggest =
    canEdit && aiConfigured && onSuggestWithAi ? (
      <Button
        data-prep-write
        data-prep-ai
        disabled={offline}
        title={offline ? NEEDS_CONNECTION : undefined}
        onClick={onSuggestWithAi}
      >
        <SparkleIcon /> Suggest with AI
      </Button>
    ) : null;

  const addButton = (
    <Button type="submit" variant="fill" disabled={addAct.busy || offline} data-prep-write data-prep-add-submit>
      {addAct.busy ? "Adding…" : "Add"}
    </Button>
  );

  return (
    <section className={viewStyles.view} id="prep" aria-labelledby="prep-title" data-prep-view>
      <ViewHead
        id="prep-title"
        title="Prep"
        status={
          totalCount > 0 ? (
            <span className={viewStyles.status} role="status" aria-live="polite" data-prep-progress>
              {packedCount} of {totalCount} packed
            </span>
          ) : null
        }
      >
        {totalCount > 0 ? suggest : null}
      </ViewHead>
      {!canEdit ? (
        <p className="note">Read only. {trip.ownerName ?? "The owner"} and editors manage this checklist.</p>
      ) : null}
      {totalCount > 0 ? (
        <div
          className={styles.progressTrack}
          role="progressbar"
          aria-label="Packing progress"
          aria-valuemin={0}
          aria-valuemax={totalCount}
          aria-valuenow={packedCount}
          aria-valuetext={`${packedCount} of ${totalCount} packed (${progressPct}%)`}
        >
          <div className={styles.progressFill} style={{ transform: `scaleX(${progressRatio})` }} />
        </div>
      ) : null}

      {canEdit ? (
        <form className={viewStyles.form} onSubmit={(e) => void handleAdd(e)} noValidate data-prep-add-form>
          {addAct.error ? (
            <Banner tone="danger" role="alert">
              {addAct.error}
            </Banner>
          ) : null}
          <div className={viewStyles.quick}>
            <Field label="Item" hideLabel htmlFor={fid("label")} className={viewStyles.quickMain}>
              <input
                id={fid("label")}
                value={addDraft.label}
                onChange={(e) => setAddDraft((d) => ({ ...d, label: e.target.value }))}
                placeholder="Add an item"
                maxLength={200}
                data-prep-write
              />
            </Field>
            <Field label="Category" hideLabel htmlFor={fid("category")} className={viewStyles.quickSelect}>
              <CategorySelect
                id={fid("category")}
                value={addDraft.category}
                onChange={(category) => setAddDraft((d) => ({ ...d, category }))}
                writeAttr
              />
            </Field>
            {more ? null : addButton}
          </div>
          <Button variant="link" className={viewStyles.more} aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? "Fewer fields" : "More fields"}
          </Button>
          {more ? (
            <>
              <Field label="Note (optional)" htmlFor={fid("note")}>
                <input
                  id={fid("note")}
                  value={addDraft.note}
                  onChange={(e) => setAddDraft((d) => ({ ...d, note: e.target.value }))}
                  placeholder="Quantity, reminder, or where to pack it"
                  maxLength={500}
                  data-prep-write
                />
              </Field>
              <div className={viewStyles.actions}>{addButton}</div>
            </>
          ) : null}
        </form>
      ) : null}

      {countByCategory.size > 1 ? (
        <div data-prep-filters>
          <Tabs
            label="Filter checklist by category"
            selected={filter}
            onSelect={setFilter}
            tabs={[
              { id: "all" as const, label: "All", count: totalCount },
              ...CHECKLIST_CATEGORIES.filter((cat) => countByCategory.has(cat)).map((cat) => ({
                id: cat,
                label: CHECKLIST_CATEGORY_LABEL[cat],
                count: countByCategory.get(cat),
              })),
            ]}
          />
        </div>
      ) : null}

      {totalCount === 0 ? (
        <EmptyView action={suggest}>Things to pack and do before you go, ticked off as you do them.</EmptyView>
      ) : (
        groups.map((group) => {
          const done = group.items.filter((i) => i.packed).length;
          return (
            <section
              key={group.category}
              className={viewStyles.view}
              aria-labelledby={`prep-cat-${group.category}`}
              data-prep-category={group.category}
            >
              <h3 className={viewStyles.group} id={`prep-cat-${group.category}`}>
                {group.title}{" "}
                <span className={viewStyles.status}>
                  {done}/{group.items.length}
                </span>
              </h3>
              <RowList>
                {group.items.map((item) => {
                  const isEditing = editingId === item.id;
                  // Ticking works without a connection; the rest of the list is edited online.
                  const isTemp = item.id.startsWith("opt-prep-");
                  const locked = isTemp || offline;
                  const checkId = fid(`check-${item.id}`);
                  return (
                    <li
                      key={item.id}
                      className={viewStyles.row}
                      data-packed={item.packed ? "true" : undefined}
                      data-checklist-item={item.id}
                    >
                      {isEditing ? (
                        <form
                          className={cx(viewStyles.full, viewStyles.form)}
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
                          <Field label="Item" htmlFor={fid(`edit-label-${item.id}`)}>
                            <input
                              id={fid(`edit-label-${item.id}`)}
                              value={editDraft.label}
                              onChange={(e) => setEditDraft((d) => ({ ...d, label: e.target.value }))}
                              maxLength={200}
                              autoFocus
                            />
                          </Field>
                          <Field label="Category" htmlFor={fid(`edit-cat-${item.id}`)}>
                            <CategorySelect
                              id={fid(`edit-cat-${item.id}`)}
                              value={editDraft.category}
                              onChange={(category) => setEditDraft((d) => ({ ...d, category }))}
                            />
                          </Field>
                          <Field label="Note" htmlFor={fid(`edit-note-${item.id}`)}>
                            <input
                              id={fid(`edit-note-${item.id}`)}
                              value={editDraft.note}
                              onChange={(e) => setEditDraft((d) => ({ ...d, note: e.target.value }))}
                              maxLength={500}
                            />
                          </Field>
                          <div className={viewStyles.actions}>
                            <Button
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
                        <>
                          <div className={styles.check}>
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
                              {item.note ? <span className={viewStyles.sub}>{item.note}</span> : null}
                            </label>
                          </div>
                          {canEdit ? (
                            <div className={viewStyles.side}>
                              <KebabMenu
                                label={`More for ${item.label}`}
                                data-prep-write
                                actions={[
                                  {
                                    label: "Edit",
                                    icon: <EditIcon />,
                                    disabled: locked,
                                    title: offline ? NEEDS_CONNECTION : undefined,
                                    onClick: () => {
                                      editAct.setError(null);
                                      setEditingId(item.id);
                                      setEditDraft({
                                        label: item.label,
                                        category: item.category,
                                        note: item.note ?? "",
                                      });
                                    },
                                  },
                                  {
                                    label: "Delete",
                                    icon: <TrashIcon />,
                                    danger: true,
                                    disabled: locked,
                                    title: offline ? NEEDS_CONNECTION : undefined,
                                    onClick: () => void handleDelete(item),
                                  },
                                ]}
                              />
                            </div>
                          ) : null}
                        </>
                      )}
                    </li>
                  );
                })}
              </RowList>
            </section>
          );
        })
      )}
    </section>
  );
}
