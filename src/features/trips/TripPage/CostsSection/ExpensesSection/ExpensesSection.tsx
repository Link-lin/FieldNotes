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
import { isDate, tripStatus } from "@/shared/time";
import { Button } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { Field, FieldGrid } from "@/components/ui/Field/Field";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { defaultPaidByUser, PaidByOptions } from "@/components/ui/PaidByOptions/PaidByOptions";
import { Tag } from "@/components/ui/Tag/Tag";
import { useToast } from "@/components/ui/Toast/Toast";
import { newDeviceId } from "@/lib/device-id";
import { outbox } from "@/lib/outbox-client";
import { api } from "@/lib/api";
import { cx } from "@/lib/cx";
import { focusById } from "@/lib/dom";
import { fmtFullDate } from "@/lib/format";
import { NEEDS_CONNECTION } from "@/lib/api";
import { useOnline } from "@/lib/connection";
import { useUnsent, WAITING } from "@/lib/unsent";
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

type EditorState =
  | { mode: "add"; draft: ExpenseDraft; error: string | null }
  | { mode: "edit"; exp: TripExpenseDTO; draft: ExpenseDraft; error: string | null }
  | null;

const sortExpenses = (list: readonly TripExpenseDTO[]) =>
  [...list].sort((a, b) => b.expenseDate.localeCompare(a.expenseDate) || b.createdAt.localeCompare(a.createdAt));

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
  editId,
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
  editId?: string;
}) {
  return (
    <form
      className={styles.form}
      data-add-expense-form={editId ? undefined : "true"}
      data-edit-expense-form={editId}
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
      <FieldGrid>
        <Field label="Title" htmlFor={`${idPrefix}-title`} wide>
          <input
            id={`${idPrefix}-title`}
            type="text"
            maxLength={160}
            value={draft.title}
            placeholder="e.g. Rental car fuel"
            onChange={(e) => onChange({ title: e.target.value })}
            disabled={busy}
          />
        </Field>
        <Field label="Category" htmlFor={`${idPrefix}-category`}>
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
        </Field>
        <Field label="Amount" htmlFor={`${idPrefix}-amount`}>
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
        </Field>
        <Field label="Date" htmlFor={`${idPrefix}-date`}>
          <input
            id={`${idPrefix}-date`}
            type="date"
            value={draft.expenseDate}
            onChange={(e) => onChange({ expenseDate: e.target.value })}
            disabled={busy}
          />
        </Field>
        {showPaidBy ? (
          <Field label="Paid by" htmlFor={`${idPrefix}-paid-by`}>
            <select
              id={`${idPrefix}-paid-by`}
              value={draft.paidByUserId}
              onChange={(e) => onChange({ paidByUserId: e.target.value })}
              disabled={busy}
            >
              <PaidByOptions members={members} value={draft.paidByUserId} />
            </select>
          </Field>
        ) : null}
        <Field
          label={
            <>
              Notes <span className="muted">(optional)</span>
            </>
          }
          htmlFor={`${idPrefix}-notes`}
          wide
        >
          <input
            id={`${idPrefix}-notes`}
            type="text"
            maxLength={500}
            value={draft.notes}
            placeholder="Split details, merchant, or memo"
            onChange={(e) => onChange({ notes: e.target.value })}
            disabled={busy}
          />
        </Field>
      </FieldGrid>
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

/** M13: compact standalone trip expenses list & inline add/edit controls inside `CostsSection`. */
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
  const [editor, setEditor] = useState<EditorState>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const offline = !useOnline();
  const unsent = useUnsent();

  if (!canEdit && expenses.length === 0) return null;

  const memberNameById = new Map(members.map((m) => [m.id, m.name]));
  const defaultPayer = defaultPaidByUser(members, currentUserId);

  function openEditor(exp?: TripExpenseDTO) {
    if (exp) {
      setEditor({
        mode: "edit",
        exp,
        draft: {
          title: exp.title,
          category: exp.category,
          amount: exp.amount,
          currency: exp.currency,
          expenseDate: exp.expenseDate,
          paidByUserId: exp.paidByUserId ?? "",
          notes: exp.notes ?? "",
        },
        error: null,
      });
      return focusById(`${id}-edit-title`);
    }
    setEditor({
      mode: "add",
      draft: {
        title: "",
        category: "other",
        amount: "",
        currency: trip.budget?.currency ?? defaultCurrency,
        // Spent while travelling is spent today; anything else is dated at the start of the trip.
        expenseDate: tripStatus(trip.startDate, trip.endDate, trip.today) === "ongoing" ? trip.today : trip.startDate,
        paidByUserId: defaultPayer,
        notes: "",
      },
      error: null,
    });
    focusById(`${id}-add-title`);
  }

  async function submitEditor() {
    if (!editor || busyId) return;
    const msg = validateDraft(editor.draft);
    if (msg) return setEditor((cur) => (cur ? { ...cur, error: msg } : cur));

    const { draft } = editor;
    const isAdd = editor.mode === "add";
    const includePayer = isAdd ? members.length > 1 : members.length > 1 || Boolean(editor.exp.paidByUserId);
    const payload = {
      title: draft.title.trim(),
      category: draft.category,
      amount: draft.amount.trim(),
      currency: draft.currency,
      expenseDate: draft.expenseDate,
      paidByUserId: includePayer ? draft.paidByUserId || null : isAdd ? null : editor.exp.paidByUserId,
      notes: draft.notes.trim() || null,
    };

    if (isAdd) {
      const expense = { id: newDeviceId(), ...payload };
      setBusyId("add");
      const r = await outbox.add(
        {
          tripId: trip.id,
          tripTitle: trip.title,
          label: `Add expense "${expense.title}"`,
          change: { kind: "addExpense", expense },
        },
        { wait: true },
      );
      setBusyId(null);
      if (r.state === "rejected") return setEditor((cur) => (cur ? { ...cur, error: r.message } : cur));
      setEditor(null);
      return toast({ message: `Added "${expense.title}".`, quiet: true });
    }

    const prevExpenses = [...expenses];
    const nowIso = new Date().toISOString();
    const targetId = editor.exp.id;
    onExpensesChanged(
      sortExpenses(prevExpenses.map((e) => (e.id === targetId ? { ...e, ...payload, updatedAt: nowIso } : e))),
    );
    setBusyId(targetId);
    setEditor((cur) => (cur ? { ...cur, error: null } : cur));

    const res = await api<TripExpenseDTO>("PATCH", `/api/trips/${trip.id}/expenses/${targetId}`, payload);
    setBusyId(null);
    if (!res.ok) {
      onExpensesChanged(prevExpenses);
      return setEditor((cur) => (cur ? { ...cur, error: res.message } : cur));
    }
    onExpensesChanged(sortExpenses(prevExpenses.map((e) => (e.id === targetId ? res.data : e))));
    setEditor(null);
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
      return toast({ message: res.message });
    }
    if (editor?.mode === "edit" && editor.exp.id === exp.id) setEditor(null);
    router.refresh();
    toast({ message: `Removed "${exp.title}".`, quiet: true });
  }

  const updateDraft = (patch: Partial<ExpenseDraft>) =>
    setEditor((cur) => (cur ? { ...cur, draft: { ...cur.draft, ...patch } } : cur));

  return (
    <Card className={styles.card} data-expenses-section>
      <div className={styles.head}>
        <div className={styles.titleWrap}>
          <h3 className={styles.title}>Other trip expenses</h3>
          {expenses.length > 0 ? <span className={cx("mono", styles.count)}>{expenses.length}</span> : null}
        </div>
        {canEdit && editor?.mode !== "add" ? (
          <Button variant="quiet" onClick={() => openEditor()} data-add-expense-toggle>
            + Add expense
          </Button>
        ) : null}
      </div>

      {editor?.mode === "add" ? (
        <ExpenseForm
          idPrefix={`${id}-add`}
          draft={editor.draft}
          onChange={updateDraft}
          members={members}
          showPaidBy={members.length > 1}
          recentCurrencies={recentCurrencies}
          submitLabel={busyId === "add" ? "Adding…" : "Add"}
          busy={busyId === "add"}
          error={editor.error}
          onSubmit={() => void submitEditor()}
          onCancel={() => setEditor(null)}
        />
      ) : null}

      {expenses.length === 0 ? (
        editor?.mode !== "add" ? (
          <p className="note">
            No standalone expenses yet. Track fuel, groceries, transit passes, or shared gear outside the itinerary.
          </p>
        ) : null
      ) : (
        <ul className={styles.list}>
          {expenses.map((exp) => {
            const payerName = exp.paidByUserId ? (memberNameById.get(exp.paidByUserId) ?? "Former member") : null;
            if (editor?.mode === "edit" && editor.exp.id === exp.id) {
              return (
                <li key={exp.id} className={styles.itemEdit} data-expense-row={exp.id}>
                  <ExpenseForm
                    idPrefix={`${id}-edit`}
                    draft={editor.draft}
                    onChange={updateDraft}
                    members={members}
                    showPaidBy={members.length > 1 || Boolean(exp.paidByUserId) || Boolean(editor.draft.paidByUserId)}
                    recentCurrencies={recentCurrencies}
                    submitLabel={busyId === exp.id ? "Saving…" : "Save"}
                    busy={busyId === exp.id}
                    error={editor.error}
                    onSubmit={() => void submitEditor()}
                    onCancel={() => setEditor(null)}
                    editId={exp.id}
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
                    {unsent.held.has(exp.id) ? <Tag tone="soft">{WAITING}</Tag> : null}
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
                        onClick={() => openEditor(exp)}
                        disabled={busyId !== null || offline || unsent.ids.has(exp.id)}
                        title={offline ? NEEDS_CONNECTION : undefined}
                        data-edit-expense={exp.id}
                        aria-label={`Edit ${exp.title}`}
                      >
                        Edit
                      </Button>
                      <Button
                        variant="quiet"
                        className={cx(styles.actionBtn, styles.deleteBtn)}
                        onClick={() => void handleDelete(exp)}
                        disabled={busyId !== null || offline || unsent.ids.has(exp.id)}
                        title={offline ? NEEDS_CONNECTION : undefined}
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
