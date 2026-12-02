import type { DashboardDTO } from "@/shared/dto";
import { Button, ButtonLink } from "@/components/ui/Button/Button";
import { PlusIcon } from "@/components/ui/Icon/icons";
import { localToday, useClientValue } from "@/lib/client-value";
import { cx } from "@/lib/cx";
import { fmtShort } from "@/lib/format";
import styles from "./Hero.module.css";

/** Empty-state introduction shown in place of the globe when the account has no trips yet (DASH-7). */
export function Hero({ data, onCreate, className }: { data: DashboardDTO; onCreate: () => void; className?: string }) {
  // The viewer's own calendar date, read in the browser: the server's clock may be in another zone.
  const today = useClientValue<string | null>(localToday, null);
  return (
    <section className={cx(styles.hero, className)}>
      <p className={cx("mono", styles.eyebrow)}>Your atlas{today ? ` · today is ${fmtShort(today)}` : ""}</p>
      <h1 className={styles.title}>
        Every trip, on one <em>globe.</em>
      </h1>
      <p className={styles.lede}>
        The places you have been and the places you are going, pinned once and easy to find again. Create your first
        trip or import an AI plan to place it on the atlas.
      </p>
      {data.canCreateTrips ? (
        <div className="cluster">
          <Button variant="fill" onClick={onCreate}>
            <PlusIcon /> New trip
          </Button>
          <ButtonLink href="/import">Create from an AI plan</ButtonLink>
        </div>
      ) : null}
    </section>
  );
}
