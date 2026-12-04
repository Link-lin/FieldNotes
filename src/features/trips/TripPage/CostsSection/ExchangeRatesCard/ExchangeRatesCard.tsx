"use client";

import { useState } from "react";
import type {
  ConvertedBudgetComparisonDTO,
  PaidTotalDTO,
  PlannedTotalDTO,
  TripDetailDTO,
  TripExchangeRateDTO,
} from "@/shared/dto";
import { formatMoney, isPositiveRate, trimAmount } from "@/shared/money";
import { Button } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { useToast } from "@/components/ui/Toast/Toast";
import { api } from "@/lib/api";
import { cx } from "@/lib/cx";
import { fmtShort, plural } from "@/lib/format";
import styles from "./ExchangeRatesCard.module.css";

type SaveResponse = {
  exchangeRates: TripExchangeRateDTO[];
  convertedBudgetComparison: ConvertedBudgetComparisonDTO | null;
};
type RefreshResponse = SaveResponse & { updatedCurrencies: string[]; unavailableCurrencies: string[] };

/** BUDGET-10: Display-only multi-currency converted budget overview card and owner FX editor. */
export function ExchangeRatesCard({
  trip,
  plannedTotals,
  paidTotals,
  exchangeRates,
  comparison,
  canManage,
  onExchangeRatesChanged,
}: {
  trip: TripDetailDTO["trip"];
  plannedTotals: readonly PlannedTotalDTO[];
  paidTotals: readonly PaidTotalDTO[];
  exchangeRates: readonly TripExchangeRateDTO[];
  comparison: ConvertedBudgetComparisonDTO | null;
  canManage: boolean;
  onExchangeRatesChanged: (nextRates: TripExchangeRateDTO[]) => void;
}) {
  const toast = useToast();
  const budget = trip.budget;
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  if (!budget) return null;
  const budgetCurrency = budget.currency;
  const foreignCurrencySet = new Set<string>([
    ...plannedTotals.map((t) => t.currency),
    ...paidTotals.map((p) => p.currency),
    ...exchangeRates.map((r) => r.fromCurrency),
  ]);
  foreignCurrencySet.delete(budgetCurrency);
  if (foreignCurrencySet.size === 0) return null;

  const foreignCurrencies = [...foreignCurrencySet].sort();
  const activeRates = exchangeRates.filter((r) => r.toCurrency === budgetCurrency);
  const savedByCurrency = new Map(activeRates.map((r) => [r.fromCurrency, r]));
  const busy = refreshing || saving;

  const conv: ConvertedBudgetComparisonDTO = comparison ?? {
    currency: budgetCurrency,
    budget: budget.amount,
    convertedPlanned: "0",
    convertedPaid: "0",
    remaining: budget.amount,
    over: false,
    unverifiedCount: 0,
    convertedCurrencies: [],
    missingCurrencies: [],
  };
  const budgetNum = Number(conv.budget);
  const plannedNum = Number(conv.convertedPlanned);
  const pct = Math.min(100, budgetNum > 0 ? (plannedNum / budgetNum) * 100 : plannedNum > 0 ? 100 : 0);

  const closeEditor = () => {
    setEditing(false);
    setErrors({});
    setFormError(null);
  };

  function clearErr(cur: string) {
    setErrors((prev) => {
      if (!(cur in prev)) return prev;
      const next = { ...prev };
      delete next[cur];
      return next;
    });
  }

  async function handleRefresh() {
    if (!canManage || busy) return;
    setRefreshing(true);
    setFormError(null);
    const res = await api<RefreshResponse>("POST", `/api/trips/${trip.id}/exchange-rates/refresh`, {});
    setRefreshing(false);
    if (!res.ok) return toast({ message: res.message });
    onExchangeRatesChanged(res.data.exchangeRates);
    if (editing) {
      const updatedMap = new Map(
        res.data.exchangeRates.filter((r) => r.toCurrency === budgetCurrency).map((r) => [r.fromCurrency, r.rate]),
      );
      setDrafts((prev) => ({
        ...prev,
        ...Object.fromEntries(foreignCurrencies.filter((c) => updatedMap.has(c)).map((c) => [c, updatedMap.get(c)!])),
      }));
    }
    const { updatedCurrencies: up, unavailableCurrencies: un } = res.data;
    if (up.length && !un.length) toast({ message: `Updated reference rates for ${up.join(", ")}.`, quiet: true });
    else if (up.length && un.length)
      toast({ message: `Updated ${up.join(", ")}; reference rates unavailable for ${un.join(", ")}.` });
    else if (un.length)
      toast({ message: `Reference rates unavailable for ${un.join(", ")}. Enter a manual rate instead.` });
    else toast({ message: "Exchange rates are up to date.", quiet: true });
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!canManage || busy) return;
    const nextErrors: Record<string, string> = {};
    const toPut: Array<{ fromCurrency: string; toCurrency: string; rate: string }> = [];
    const toDelete: string[] = [];
    for (const cur of foreignCurrencies) {
      const raw = (drafts[cur] ?? "").trim();
      if (!raw) {
        if (savedByCurrency.has(cur)) toDelete.push(cur);
      } else if (!isPositiveRate(raw)) nextErrors[cur] = "Enter a positive rate with up to 10 decimal places.";
      else toPut.push({ fromCurrency: cur, toCurrency: budgetCurrency, rate: raw });
    }
    if (Object.keys(nextErrors).length) {
      setErrors(nextErrors);
      setFormError("Fix the highlighted exchange rates.");
      return;
    }
    if (!toPut.length && !toDelete.length) return setEditing(false);

    setSaving(true);
    setErrors({});
    setFormError(null);
    const prevRates = [...exchangeRates];
    const replacedSet = new Set([...toDelete, ...toPut.map((p) => p.fromCurrency)]);
    const nowIso = new Date().toISOString();
    onExchangeRatesChanged(
      [
        ...prevRates.filter((r) => !(r.toCurrency === budgetCurrency && replacedSet.has(r.fromCurrency))),
        ...toPut.map((p) => ({
          ...p,
          rate: trimAmount(p.rate),
          source: "manual" as const,
          fetchedAt: null,
          updatedAt: nowIso,
        })),
      ].sort((a, b) => a.fromCurrency.localeCompare(b.fromCurrency)),
    );

    const reqs: Array<() => Promise<{ ok: true; data: SaveResponse } | { ok: false; message: string }>> = [
      ...(toPut.length
        ? [() => api<SaveResponse>("PUT", `/api/trips/${trip.id}/exchange-rates`, { rates: toPut })]
        : []),
      ...toDelete.map(
        (cur) => () => api<SaveResponse>("DELETE", `/api/trips/${trip.id}/exchange-rates/${encodeURIComponent(cur)}`),
      ),
    ];
    let latestRates: TripExchangeRateDTO[] | null = null;
    for (const runReq of reqs) {
      const res = await runReq();
      if (!res.ok) {
        setSaving(false);
        onExchangeRatesChanged(latestRates ?? prevRates);
        return setFormError(res.message);
      }
      latestRates = res.data.exchangeRates;
    }
    setSaving(false);
    if (latestRates) onExchangeRatesChanged(latestRates);
    setEditing(false);
    toast({ message: toPut.length ? "Saved exchange rates." : "Cleared exchange rate.", quiet: true });
  }

  return (
    <Card className={styles.card} data-converted-budget-card>
      <div className={styles.topRow}>
        <span className={cx("mono", styles.eyebrow)}>All currencies · display-only in {conv.currency}</span>
        {canManage ? (
          <div className={styles.controls}>
            <Button variant="outline" disabled={busy} onClick={() => void handleRefresh()} data-fx-refresh>
              {refreshing ? "Fetching…" : "Fetch reference rates"}
            </Button>
            <Button
              variant="quiet"
              aria-expanded={editing}
              disabled={busy}
              onClick={() => {
                if (editing) return closeEditor();
                setDrafts(Object.fromEntries(foreignCurrencies.map((c) => [c, savedByCurrency.get(c)?.rate ?? ""])));
                setErrors({});
                setFormError(null);
                setEditing(true);
              }}
              data-fx-edit-toggle
            >
              {editing ? "Close editor" : "Edit rates"}
            </Button>
          </div>
        ) : null}
      </div>

      <div className={styles.headline}>
        <b className={styles.total}>~{formatMoney(conv.convertedPlanned, conv.currency)}</b>
        <span className={cx("mono", styles.headlineSub)}>Estimated planned total</span>
      </div>
      <div className={styles.budgetBar} data-over={conv.over} aria-hidden="true">
        <i style={{ width: `${pct}%` }} />
      </div>
      <span className={styles.budgetText} data-over={conv.over}>
        {conv.over
          ? `Over budget by ~${formatMoney(conv.remaining, conv.currency)} (budget ${formatMoney(conv.budget, conv.currency)})`
          : `~${formatMoney(conv.remaining, conv.currency)} left of your ${formatMoney(conv.budget, conv.currency)} budget`}
      </span>

      {Number(conv.convertedPaid) > 0 ? (
        <div className={styles.paidRow}>
          <span className={cx("mono", styles.paidLabel)}>Paid so far (converted)</span>
          <b className={styles.paidAmount}>~{formatMoney(conv.convertedPaid, conv.currency)}</b>
        </div>
      ) : null}

      {activeRates.length > 0 ? (
        <ul className={styles.rateList} data-fx-rate-list>
          {activeRates.map((r) => (
            <li key={`${r.fromCurrency}->${r.toCurrency}`} className={styles.ratePill}>
              <span className={styles.rateValue}>
                1 {r.fromCurrency} = {r.rate} {r.toCurrency}
              </span>
              <span className={cx("mono", styles.rateMeta)}>
                {r.source === "reference" && r.fetchedAt
                  ? `reference · ${fmtShort(r.fetchedAt.slice(0, 10))}`
                  : "manual"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {conv.missingCurrencies.length > 0 ? (
        <p className={styles.missingNote} data-fx-missing-note>
          {conv.missingCurrencies.join(", ")} not yet included —{" "}
          {canManage
            ? "fetch reference rates or enter a rate below."
            : "waiting for a trip owner to set exchange rates."}
        </p>
      ) : null}
      {conv.unverifiedCount > 0 ? (
        <p className="note">Includes {plural(conv.unverifiedCount, "unverified AI estimate")}.</p>
      ) : null}

      {editing && canManage ? (
        <form className={styles.editor} onSubmit={(e) => void handleSave(e)} noValidate>
          <p className="note">
            Enter how many {budgetCurrency} equal 1 unit of each currency (for example, <code>0.0067</code> for JPY).
          </p>
          <div className={styles.editorRows}>
            {foreignCurrencies.map((cur) => {
              const err = errors[cur];
              const errId = err ? `fx-err-${cur}` : undefined;
              return (
                <div key={cur} className={styles.editorItem}>
                  <div className={styles.editorRow}>
                    <label className={styles.editorPrefix} htmlFor={`fx-rate-${cur}`}>
                      1 {cur} =
                    </label>
                    <input
                      id={`fx-rate-${cur}`}
                      className={styles.input}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0.0000"
                      value={drafts[cur] ?? ""}
                      aria-label={`Exchange rate from ${cur} to ${budgetCurrency}`}
                      aria-invalid={err ? "true" : undefined}
                      aria-describedby={errId}
                      onChange={(e) => {
                        setDrafts((prev) => ({ ...prev, [cur]: e.target.value }));
                        clearErr(cur);
                      }}
                      data-fx-input={cur}
                    />
                    <span className={cx("mono", styles.editorSuffix)}>{budgetCurrency}</span>
                    {savedByCurrency.has(cur) ? (
                      <Button
                        variant="quiet"
                        disabled={busy}
                        onClick={() => {
                          setDrafts((prev) => ({ ...prev, [cur]: "" }));
                          clearErr(cur);
                        }}
                        data-fx-clear={cur}
                      >
                        Clear
                      </Button>
                    ) : null}
                  </div>
                  {err ? (
                    <p id={errId} className={styles.fieldError} role="alert">
                      {err}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
          {formError ? (
            <p className={styles.fieldError} role="alert">
              {formError}
            </p>
          ) : null}
          <div className={styles.editorActions}>
            <Button variant="fill" type="submit" disabled={busy} data-fx-save>
              {saving ? "Saving…" : "Save rates"}
            </Button>
            <Button variant="quiet" disabled={busy} onClick={closeEditor}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
    </Card>
  );
}
