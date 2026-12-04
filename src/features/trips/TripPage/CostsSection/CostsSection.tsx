import type { PaidTotalDTO, PlannedTotalDTO, TripDetailDTO, TripExchangeRateDTO, TripExpenseDTO } from "@/shared/dto";
import { formatMoney, paidByMemberOf } from "@/shared/money";
import { Button } from "@/components/ui/Button/Button";
import { Card } from "@/components/ui/Card/Card";
import { Section } from "@/components/ui/Section/Section";
import { cx } from "@/lib/cx";
import { plural, TYPE_LABEL } from "@/lib/format";
import { ExchangeRatesCard } from "./ExchangeRatesCard/ExchangeRatesCard";
import { ExpensesSection } from "./ExpensesSection/ExpensesSection";
import { PaidBySummary } from "./PaidBySummary/PaidBySummary";
import styles from "./CostsSection.module.css";

type CurrencyCard = {
  currency: string;
  planned: PlannedTotalDTO | null;
  paid: PaidTotalDTO | null;
};

/**
 * BUDGET-6, BUDGET-7, BUDGET-8, BUDGET-10: one exact card per currency (never added or converted),
 * plus an optional display-only converted budget overview above when a budget and foreign currencies
 * coexist, recorded Paid so far alongside Planned per currency, a breakdown by type, and AI estimate notes.
 */
export function CostsSection({
  data,
  canManage,
  canEdit = canManage,
  defaultCurrency,
  onSetBudget,
  onExchangeRatesChanged,
  onExpensesChanged,
}: {
  data: TripDetailDTO;
  canManage: boolean;
  canEdit?: boolean;
  defaultCurrency?: string;
  onSetBudget: () => void;
  onExchangeRatesChanged?: (nextRates: TripExchangeRateDTO[]) => void;
  onExpensesChanged?: (nextExpenses: TripExpenseDTO[]) => void;
}) {
  const {
    trip,
    items,
    plannedTotals: totals,
    paidTotals,
    budgetComparison: cmp,
    exchangeRates,
    convertedBudgetComparison = null,
    members = [],
    expenses = [],
    currentUserId,
    recentCurrencies = [],
  } = data;
  const plannedByCurrency = new Map(totals.map((t) => [t.currency, t]));
  const paidByCurrency = new Map(paidTotals.map((p) => [p.currency, p]));

  const currencies = new Set<string>([
    ...totals.map((t) => t.currency),
    ...paidTotals.map((p) => p.currency),
    ...(trip.budget ? [trip.budget.currency] : []),
  ]);

  const cards: CurrencyCard[] = [...currencies]
    .sort((a, b) => {
      const budgetDiff = Number(b === trip.budget?.currency) - Number(a === trip.budget?.currency);
      return budgetDiff !== 0 ? budgetDiff : a.localeCompare(b);
    })
    .map((currency) => ({
      currency,
      planned: plannedByCurrency.get(currency) ?? null,
      paid: paidByCurrency.get(currency) ?? null,
    }));

  const hasAny = cards.length > 0;
  const hasAttributedPayment =
    items.some((i) => Boolean(i.paidPrice?.paidByUserId)) || expenses.some((e) => Boolean(e.paidByUserId));
  const showPaidBySummary = (members.length > 1 && paidTotals.length > 0) || hasAttributedPayment;
  const paidByMembers = showPaidBySummary ? paidByMemberOf(items, expenses, members, exchangeRates, trip.budget) : [];
  const fallbackCurrency = defaultCurrency ?? trip.budget?.currency ?? recentCurrencies[0] ?? "USD";

  return (
    <Section title="Planned costs" titleId="costs-title">
      {!hasAny ? (
        <Card className={styles.empty}>
          <p className="note">
            No prices yet.{canManage ? " Add a price to an event, or set a budget for the trip." : ""}
          </p>
          {canManage ? (
            <div>
              <Button variant="quiet" data-set-budget onClick={onSetBudget}>
                Set a budget
              </Button>
            </div>
          ) : null}
        </Card>
      ) : (
        <>
          <ExchangeRatesCard
            trip={trip}
            plannedTotals={totals}
            paidTotals={paidTotals}
            exchangeRates={exchangeRates}
            comparison={convertedBudgetComparison}
            canManage={canManage}
            onExchangeRatesChanged={(nextRates) => onExchangeRatesChanged?.(nextRates)}
          />
          <div className={styles.costs} data-costs-grid>
            {cards.map(({ currency, planned, paid }) => {
              const plannedTotal = planned?.total ?? "0";
              const priceCount = planned?.priceCount ?? 0;
              const isPaidOnly = priceCount === 0 && Boolean(paid && paid.paidCount > 0) && cmp?.currency !== currency;
              const paidDenominator =
                planned && Number(planned.total) > 0
                  ? Number(planned.total)
                  : cmp && cmp.currency === currency && Number(cmp.budget) > 0
                    ? Number(cmp.budget)
                    : 0;
              const paidPct =
                paid && paidDenominator > 0
                  ? Math.min(100, Math.round((Number(paid.total) / paidDenominator) * 100))
                  : 0;

              return (
                <Card className={styles.cost} key={currency} data-cost-currency={currency}>
                  <div className={cx("mono", styles.head)}>
                    <span>{currency}</span>
                    <span>
                      {priceCount > 0
                        ? plural(priceCount, "price")
                        : paid
                          ? plural(paid.paidCount, "paid item")
                          : "0 prices"}
                    </span>
                  </div>
                  {isPaidOnly && paid ? (
                    <>
                      <div className={styles.headline} data-paid-only-hero={currency}>
                        <b className={styles.total}>{formatMoney(paid.total, currency)}</b>
                        <span className={cx("mono", styles.headlineSub)}>Paid</span>
                      </div>
                      <p className="note">No planned prices in this currency.</p>
                    </>
                  ) : (
                    <>
                      <div className={styles.headline}>
                        <b className={styles.total}>{formatMoney(plannedTotal, currency)}</b>
                        <span className={cx("mono", styles.headlineSub)}>Planned</span>
                      </div>
                      {cmp && cmp.currency === currency ? (
                        <>
                          <div className={styles.budgetBar} data-over={cmp.over} aria-hidden="true">
                            <i
                              style={{
                                width: `${Math.min(100, Number(cmp.budget) > 0 ? (Number(cmp.planned) / Number(cmp.budget)) * 100 : 100)}%`,
                              }}
                            />
                          </div>
                          <span className={styles.budgetText} data-over={cmp.over}>
                            {cmp.over
                              ? `Over budget by ${formatMoney(cmp.remaining, cmp.currency)} (budget ${formatMoney(cmp.budget, cmp.currency)})`
                              : `${formatMoney(cmp.remaining, cmp.currency)} left of your ${formatMoney(cmp.budget, cmp.currency)} budget`}
                          </span>
                        </>
                      ) : null}
                      {paid ? (
                        <div className={styles.paidBlock} data-paid-summary={currency}>
                          <div className={styles.paidRow}>
                            <span className={cx("mono", styles.paidLabel)}>Paid so far</span>
                            <b className={styles.paidAmount}>{formatMoney(paid.total, currency)}</b>
                          </div>
                          {paidDenominator > 0 ? (
                            <div className={styles.paidBar} aria-hidden="true">
                              <i style={{ width: `${paidPct}%` }} />
                            </div>
                          ) : null}
                          <span className={styles.paidMeta}>
                            {plural(paid.paidCount, "paid item")}
                            {paidDenominator > 0
                              ? ` · ${paidPct}% of ${planned && Number(planned.total) > 0 ? "planned" : "budget"}`
                              : ""}
                          </span>
                        </div>
                      ) : null}
                    </>
                  )}
                  {planned && planned.byType.length > 0 ? (
                    <>
                      <div className={styles.stack} aria-hidden="true">
                        {planned.byType.map((b) => (
                          <i
                            key={b.type}
                            data-type={b.type}
                            style={{ flex: `${Math.max(Number(b.amount), 0.0001)} 1 0` }}
                          />
                        ))}
                      </div>
                      <ul className={styles.breakdown}>
                        {planned.byType.map((b) => (
                          <li key={b.type}>
                            <i data-type={b.type} aria-hidden="true" />
                            <span>{TYPE_LABEL[b.type]}</span>
                            <b>{formatMoney(b.amount, currency)}</b>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : null}
                  {planned && planned.unverifiedCount > 0 ? (
                    <p className="note">Includes {plural(planned.unverifiedCount, "unverified AI estimate")}.</p>
                  ) : null}
                </Card>
              );
            })}
          </div>
          {cards.length > 1 ? (
            <p className="note">
              Individual currency cards stay exact in their original currency; any converted budget total above uses
              this trip&apos;s display-only exchange rates.
            </p>
          ) : null}
          {canManage ? (
            <div>
              <Button variant="link" data-set-budget onClick={onSetBudget}>
                {trip.budget ? "Change the budget" : "Set a budget"}
              </Button>
            </div>
          ) : null}
        </>
      )}
      {showPaidBySummary ? <PaidBySummary entries={paidByMembers} /> : null}
      <ExpensesSection
        trip={trip}
        expenses={expenses}
        members={members}
        currentUserId={currentUserId}
        canEdit={canEdit}
        defaultCurrency={fallbackCurrency}
        recentCurrencies={recentCurrencies}
        onExpensesChanged={(nextExpenses) => onExpensesChanged?.(nextExpenses)}
      />
    </Section>
  );
}
