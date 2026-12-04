"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import {
  EXPENSE_CATEGORIES,
  type ExpenseCategory,
  type TripDetailDTO,
  type TripExpenseDTO,
  type TripMemberSummaryDTO,
} from "@/shared/dto";
import { formatMoney, PAID_AMOUNT_PATTERN } from "@/shared/money";
import { isDate } from "@/shared/time";
import { Button } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { Tag } from "@/components/ui/Tag/Tag";
import { useToast } from "@/components/ui/Toast/Toast";
import { api } from "@/lib/api";
import { cx } from "@/lib/cx";
import { fmtFullDate } from "@/lib/format";
import styles from "./ExpensesSection.module.css";

const CATEGORY_LABEL: Record<ExpenseCategory, string> = {
  transport: "Transport",
  food: "Food",
  lodging: "Lodging",
  activity: "Activity",
  shopping: "Shopping",
  other: "Other",
};

type ExpenseDraft = {
  title: string;
  category: ExpenseCategory;
  amount: string;
  currency: string;
  expenseDate: string;
  paidByUserId: string;
  notes: string;
};

function sortExpenses(list: readonly TripExpenseDTO[]): TripExpenseDTO[] {
  return [...list].sort((a, b) => b.expenseDate.localeCompare(a.expenseDate) || b.createdAt.localeCompare(a.createdAt));
}

function defaultPayerId(members: readonly TripMemberSummaryDTO[], currentUserId: string): string {
  if (members.length <= 1) return "";
  return members.some((m) => m.id === currentUserId) ? currentUserId : "";
}

function validateDraft(d: ExpenseDraft): string | null {
  if (!d.title.trim()) return "Give the expense a title.";
  if (d.title.trim().length > 160) return "Keep the title to 160 characters or fewer.";
  const amt = d.amount.trim();
  if (!amt || !PAID_AMOUNT_PATTERN.test(amt)) return "Enter a nonnegative amount with up to 2 decimal places.";
  if (!isDate(d.expenseDate)) return "Choose a valid expense date.";
  if (d.notes.trim().length > 500) return "Keep notes to 500 characters or fewer.";
  return null;
}

function ExpenseForm({
  idPrefix,
  draft,
  onChange,
  members,
  showPaidBy,
  recentCurrencies,
  submitLabel,
  busy,
  error,
  onSubmit,
  onCancel,
  formAttr,
}: {
  idPrefix: string;
  draft: ExpenseDraft;
  onChange: (patch: Partial<ExpenseDraft>) => void;
  members: readonly TripMemberSummaryDTO[];
  showPaidBy: boolean;
  recentCurrencies: string[];
  submitLabel: string;
  busy: boolean;
  error: string | null;
  onSubmit: () => void;
  onCancel: () => void;
  formAttr?: Record<string, string>;
}) {
  const hasFormerPayer = Boolean(draft.paidByUserId && !members.some((m) => m.id === draft.paidByUserId));
  return (
    <form
      className={styles.form}
      {...formAttr}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className={styles.formGrid}>
        <div className={cx(styles.field, styles.titleField)}>
          <label htmlFor={`${idPrefix}-title`}>Title</label>
          <input
            id={`${idPrefix}-title`}
            type="text"
            maxLength={160}
            value={draft.title}
            placeholder="e.g. Rental car fuel"
            onChange={(e) => onChange({ title: e.target.value })}
            disabled={busy}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor={`${idPrefix}-category`}>Category</label>
          <select
            id={`${idPrefix}-category`}
            value={draft.category}
            onChange={(e) => onChange({ category: e.target.value as ExpenseCategory })}
            disabled={busy}
          >
            {EXPENSE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
        </div>
        <div className={styles.field}>
          <label htmlFor={`${idPrefix}-amount`}>Amount</label>
          <MoneyInput
            amountId={`${idPrefix}-amount`}
            currencyId={`${idPrefix}-currency`}
            amount={draft.amount}
            currency={draft.currency}
            onAmount={(amount) => onChange({ amount })}
            onCurrency={(currency) => onChange({ currency })}
            recent={recentCurrencies}
            currencyLabel="Expense currency"
            placeholder="0.00"
            disabled={busy}
          />
        </div>
        <div className={styles.field}>
          <label htmlFor={`${idPrefix}-date`}>Date</label>
          <input
            id={`${idPrefix}-date`}
            type="date"
            value={draft.expenseDate}
            onChange={(e) => onChange({ expenseDate: e.target.value })}
            disabled={busy}
          />
        </div>
        {showPaidBy ? (
          <div className={styles.field}>
            <label htmlFor={`${idPrefix}-paid-by`}>Paid by</label>
            <select
              id={`${idPrefix}-paid-by`}
              value={draft.paidByUserId}
              onChange={(e) => onChange({ paidByUserId: e.target.value })}
              disabled={busy}
            >
              <option value="">Unassigned</option>
              {hasFormerPayer ? <option value={draft.paidByUserId}>Former member</option> : null}
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className={cx(styles.field, styles.notesField)}>
          <label htmlFor={`${idPrefix}-notes`}>
            Notes <span className="muted">optional</span>
          </label>
          <input
            id={`${idPrefix}-notes`}
            type="text"
            maxLength={500}
            value={draft.notes}
            placeholder="Split details, merchant, or memo"
            onChange={(e) => onChange({ notes: e.target.value })}
            disabled={busy}
          />
        </div>
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className={styles.formActions}>
        <Button type="submit" variant="fill" disabled={busy}>
          {submitLabel}
        </Button>
        <Button type="button" variant="quiet" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * M13: compact standalone trip expenses list & inline add/edit controls inside `CostsSection`.
 */
export function ExpensesSection({
  trip,
  expenses,
  members,
  currentUserId,
  canEdit,
  defaultCurrency,
  recentCurrencies,
  onExpensesChanged,
}: {
  trip: TripDetailDTO["trip"];
  expenses: readonly TripExpenseDTO[];
  members: readonly TripMemberSummaryDTO[];
  currentUserId: string;
  canEdit: boolean;
  defaultCurrency: string;
  recentCurrencies: string[];
  onExpensesChanged: (nextExpenses: TripExpenseDTO[]) => void;
}) {
  const router = useRouter();
  const id = useId();
  const toast = useToast();
  const [adding, setAdding] = useState(false);
  const [addDraft, setAddDraft] = useState<ExpenseDraft | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<ExpenseDraft | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  if (!canEdit && expenses.length === 0) return null;

  const memberNameById = new Map(members.map((m) => [m.id, m.name]));
  const defaultDate = trip.today || trip.startDate;
  const fallbackCurrency = trip.budget?.currency ?? defaultCurrency;

  function openAdd() {
    setEditingId(null);
    setEditDraft(null);
    setEditError(null);
    setAddError(null);
    setAddDraft({
      title: "",
      category: "other",
      amount: "",
      currency: fallbackCurrency,
      expenseDate: defaultDate,
      paidByUserId: defaultPayerId(members, currentUserId),
      notes: "",
    });
    setAdding(true);
    requestAnimationFrame(() => document.getElementById(`${id}-add-title`)?.focus());
  }

  function closeAdd() {
    setAdding(false);
    setAddDraft(null);
    setAddError(null);
  }

  function openEdit(exp: TripExpenseDTO) {
    closeAdd();
    setEditError(null);
    setEditDraft({
      title: exp.title,
      category: exp.category,
      amount: exp.amount,
      currency: exp.currency,
      expenseDate: exp.expenseDate,
      paidByUserId: exp.paidByUserId ?? "",
      notes: exp.notes ?? "",
    });
    setEditingId(exp.id);
    requestAnimationFrame(() => document.getElementById(`${id}-edit-title`)?.focus());
  }

  function closeEdit() {
    setEditingId(null);
    setEditDraft(null);
    setEditError(null);
  }

  async function submitAdd() {
    if (!addDraft || busyId) return;
    const msg = validateDraft(addDraft);
    if (msg) {
      setAddError(msg);
      return;
    }
    const payload = {
      title: addDraft.title.trim(),
      category: addDraft.category,
      amount: addDraft.amount.trim(),
      currency: addDraft.currency,
      expenseDate: addDraft.expenseDate,
      paidByUserId: members.length > 1 ? addDraft.paidByUserId || null : null,
      notes: addDraft.notes.trim() || null,
    };

    const tempId = `temp-${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    const optimisticRow: TripExpenseDTO = {
      id: tempId,
      ...payload,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    const prevExpenses = [...expenses];
    onExpensesChanged(sortExpenses([optimisticRow, ...prevExpenses]));
    setBusyId("add");
    setAddError(null);

    const res = await api<TripExpenseDTO>("POST", `/api/trips/${trip.id}/expenses`, payload);
    setBusyId(null);
    if (!res.ok) {
      onExpensesChanged(prevExpenses);
      setAddError(res.message);
      return;
    }
    onExpensesChanged(sortExpenses([res.data, ...prevExpenses]));
    closeAdd();
    router.refresh();
    toast({ message: `Added "${res.data.title}".`, quiet: true });
  }

  async function submitEdit(exp: TripExpenseDTO) {
    if (!editDraft || busyId) return;
    const msg = validateDraft(editDraft);
    if (msg) {
      setEditError(msg);
      return;
    }
    const hadPaidByField = members.length > 1 || Boolean(exp.paidByUserId);
    const payload = {
      title: editDraft.title.trim(),
      category: editDraft.category,
      amount: editDraft.amount.trim(),
      currency: editDraft.currency,
      expenseDate: editDraft.expenseDate,
      paidByUserId: hadPaidByField ? editDraft.paidByUserId || null : exp.paidByUserId,
      notes: editDraft.notes.trim() || null,
    };

    const prevExpenses = [...expenses];
    const optimisticRow: TripExpenseDTO = {
      ...exp,
      ...payload,
      updatedAt: new Date().toISOString(),
    };
    onExpensesChanged(sortExpenses(prevExpenses.map((e) => (e.id === exp.id ? optimisticRow : e))));
    setBusyId(exp.id);
    setEditError(null);

    const res = await api<TripExpenseDTO>("PATCH", `/api/trips/${trip.id}/expenses/${exp.id}`, payload);
    setBusyId(null);
    if (!res.ok) {
      onExpensesChanged(prevExpenses);
      setEditError(res.message);
      return;
    }
    onExpensesChanged(sortExpenses(prevExpenses.map((e) => (e.id === exp.id ? res.data : e))));
    closeEdit();
    router.refresh();
    toast({ message: `Saved "${res.data.title}".`, quiet: true });
  }

  async function handleDelete(exp: TripExpenseDTO) {
    if (busyId) return;
    const prevExpenses = [...expenses];
    onExpensesChanged(prevExpenses.filter((e) => e.id !== exp.id));
    setBusyId(exp.id);

    const res = await api<void>("DELETE", `/api/trips/${trip.id}/expenses/${exp.id}`);
    setBusyId(null);
    if (!res.ok) {
      onExpensesChanged(prevExpenses);
      toast({ message: res.message });
      return;
    }
    if (editingId === exp.id) closeEdit();
    router.refresh();
    toast({ message: `Removed "${exp.title}".`, quiet: true });
  }

  return (
    <Card className={styles.card} data-expenses-section>
      <div className={styles.head}>
        <div className={styles.titleWrap}>
          <h3 className={styles.title}>Other trip expenses</h3>
          {expenses.length > 0 ? <span className={cx("mono", styles.count)}>{expenses.length}</span> : null}
        </div>
        {canEdit && !adding ? (
          <Button variant="quiet" onClick={openAdd} data-add-expense-toggle>
            + Add expense
          </Button>
        ) : null}
      </div>

      {adding && addDraft ? (
        <ExpenseForm
          idPrefix={`${id}-add`}
          draft={addDraft}
          onChange={(patch) => setAddDraft((d) => (d ? { ...d, ...patch } : d))}
          members={members}
          showPaidBy={members.length > 1}
          recentCurrencies={recentCurrencies}
          submitLabel={busyId === "add" ? "Adding…" : "Add"}
          busy={busyId === "add"}
          error={addError}
          onSubmit={() => void submitAdd()}
          onCancel={closeAdd}
          formAttr={{ "data-add-expense-form": "true" }}
        />
      ) : null}

      {expenses.length === 0 ? (
        !adding ? (
          <p className="note">
            No standalone expenses yet. Track fuel, groceries, transit passes, or shared gear outside the itinerary.
          </p>
        ) : null
      ) : (
        <ul className={styles.list}>
          {expenses.map((exp) => {
            const payerName = exp.paidByUserId ? (memberNameById.get(exp.paidByUserId) ?? "Former member") : null;
            if (editingId === exp.id && editDraft) {
              return (
                <li key={exp.id} className={styles.itemEdit} data-expense-row={exp.id}>
                  <ExpenseForm
                    idPrefix={`${id}-edit`}
                    draft={editDraft}
                    onChange={(patch) => setEditDraft((d) => (d ? { ...d, ...patch } : d))}
                    members={members}
                    showPaidBy={members.length > 1 || Boolean(exp.paidByUserId) || Boolean(editDraft.paidByUserId)}
                    recentCurrencies={recentCurrencies}
                    submitLabel={busyId === exp.id ? "Saving…" : "Save"}
                    busy={busyId === exp.id}
                    error={editError}
                    onSubmit={() => void submitEdit(exp)}
                    onCancel={closeEdit}
                    formAttr={{ "data-edit-expense-form": exp.id }}
                  />
                </li>
              );
            }
            return (
              <li key={exp.id} className={styles.row} data-expense-row={exp.id}>
                <div className={styles.main}>
                  <div className={styles.rowTop}>
                    <span className={styles.rowTitle}>{exp.title}</span>
                    <Tag tone="plain">{CATEGORY_LABEL[exp.category]}</Tag>
                  </div>
                  <div className={styles.meta}>
                    <span>{fmtFullDate(exp.expenseDate)}</span>
                    {payerName ? <span>· Paid by {payerName}</span> : null}
                    {exp.notes ? <span>· {exp.notes}</span> : null}
                  </div>
                </div>
                <div className={styles.right}>
                  <b className={styles.amount}>{formatMoney(exp.amount, exp.currency)}</b>
                  {canEdit ? (
                    <div className={styles.actions}>
                      <Button
                        variant="quiet"
                        className={styles.actionBtn}
                        onClick={() => openEdit(exp)}
                        disabled={busyId !== null}
                        data-edit-expense={exp.id}
                        aria-label={`Edit ${exp.title}`}
                      >
                        Edit
                      </Button>
                      <Button
                        variant="quiet"
                        className={cx(styles.actionBtn, styles.deleteBtn)}
                        onClick={() => void handleDelete(exp)}
                        disabled={busyId !== null}
                        data-delete-expense={exp.id}
                        aria-label={`Delete ${exp.title}`}
                      >
                        Delete
                      </Button>
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
