import { Button } from "@/components/ui/Button/Button";
import styles from "./EmptyTrip.module.css";

/** A trip with nothing planned yet: one card saying what to do first, instead of an empty card for every day. */
export function EmptyTrip({
  onPlanWithAi,
  onAddEvent,
  onSaveIdea,
  onAddExpense,
}: {
  onPlanWithAi?: () => void;
  onAddEvent?: () => void;
  onSaveIdea?: () => void;
  onAddExpense?: () => void;
}) {
  const canAct = Boolean(onPlanWithAi || onAddEvent || onSaveIdea || onAddExpense);
  return (
    <section className={styles.card} data-empty-trip aria-labelledby="empty-trip-title">
      <h2 id="empty-trip-title">Nothing planned yet</h2>
      <p>
        {canAct
          ? "Start with a draft of the days, one event you already know, or a place you might like."
          : "The plan will show here once someone adds to it."}
      </p>
      {canAct ? (
        <div className={styles.actions} data-print-hide>
          {onPlanWithAi ? (
            <Button variant="fill" data-plan-with-ai onClick={onPlanWithAi}>
              Plan it with AI
            </Button>
          ) : null}
          {onAddEvent ? (
            <Button data-add-first onClick={onAddEvent}>
              Add an event
            </Button>
          ) : null}
          {onSaveIdea ? <Button onClick={onSaveIdea}>Save an idea</Button> : null}
          {onAddExpense ? (
            <Button data-add-first-expense onClick={onAddExpense}>
              Add an expense
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
