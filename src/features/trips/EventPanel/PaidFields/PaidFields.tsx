import type { TripMemberSummaryDTO } from "@/shared/dto";
import { Button } from "@/components/ui/Button/Button";
import { Field, FieldGrid } from "@/components/ui/Field/Field";
import { MoneyInput } from "@/components/ui/MoneyInput/MoneyInput";
import { PaidByOptions } from "@/components/ui/PaidByOptions/PaidByOptions";
import { errorId, fieldId, type PaidDraft } from "../event-edit";
import styles from "./PaidFields.module.css";

type Props = {
  value: PaidDraft;
  onChange: (patch: Partial<PaidDraft>) => void;
  onClear?: () => void;
  error: (path: string) => string | undefined;
  recentCurrencies: string[];
  members?: readonly TripMemberSummaryDTO[];
  hasFormerPaidBy?: boolean;
  describedBy?: string;
};

/** BUDGET-8 / M13: recorded actual payment on an itinerary item (amount, currency, paid date, optional payer). Empty clears paid record. */
export function PaidFields({
  value: v,
  onChange,
  onClear,
  error,
  recentCurrencies,
  members = [],
  hasFormerPaidBy = false,
  describedBy,
}: Props) {
  const amountErr = error("paidPrice.amount") ?? error("paidPrice.currency") ?? error("paidPrice");
  const dateErr = error("paidPrice.paidDate");
  const paidByErr = error("paidPrice.paidByUserId");
  const showPaidBy = members.length > 1 || Boolean(v.paidByUserId) || hasFormerPaidBy;
  const desc = (path: string, errMsg: string | undefined) =>
    [errMsg ? errorId(path) : null, describedBy].filter(Boolean).join(" ") || undefined;
  return (
    <FieldGrid>
      <Field
        label={
          <>
            Paid amount <span className="muted">(optional)</span>
          </>
        }
        htmlFor={fieldId("paidPrice.amount")}
        wide
        error={amountErr}
        errorId={errorId("paidPrice.amount")}
      >
        <MoneyInput
          amountId={fieldId("paidPrice.amount")}
          currencyId={fieldId("paidPrice.currency")}
          amount={v.amount}
          currency={v.currency}
          onAmount={(amount) => onChange({ amount })}
          onCurrency={(currency) => onChange({ currency })}
          recent={recentCurrencies}
          currencyLabel="Paid currency"
          placeholder="0.00"
          invalid={!!amountErr}
          describedBy={desc("paidPrice.amount", amountErr)}
        />
      </Field>
      {v.amount.trim() ? (
        <Field
          label="Paid date"
          htmlFor={fieldId("paidPrice.paidDate")}
          wide
          error={dateErr}
          errorId={errorId("paidPrice.paidDate")}
        >
          <div className={styles.dateRow}>
            <input
              id={fieldId("paidPrice.paidDate")}
              type="date"
              value={v.paidDate}
              onChange={(e) => onChange({ paidDate: e.target.value })}
              aria-invalid={!!dateErr || undefined}
              aria-describedby={desc("paidPrice.paidDate", dateErr)}
            />
            {onClear ? (
              <Button type="button" variant="quiet" onClick={onClear}>
                Clear
              </Button>
            ) : null}
          </div>
        </Field>
      ) : null}
      {v.amount.trim() && showPaidBy ? (
        <Field
          label="Paid by"
          htmlFor={fieldId("paidPrice.paidByUserId")}
          wide
          error={paidByErr}
          errorId={errorId("paidPrice.paidByUserId")}
        >
          <select
            id={fieldId("paidPrice.paidByUserId")}
            value={v.paidByUserId ?? ""}
            onChange={(e) => onChange({ paidByUserId: e.target.value })}
            aria-invalid={!!paidByErr || undefined}
            aria-describedby={desc("paidPrice.paidByUserId", paidByErr)}
          >
            <PaidByOptions members={members} value={v.paidByUserId} />
          </select>
        </Field>
      ) : null}
    </FieldGrid>
  );
}
