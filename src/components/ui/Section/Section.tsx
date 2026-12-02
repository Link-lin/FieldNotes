import { cx } from "@/lib/cx";
import styles from "./Section.module.css";

/** A titled block of a page: small uppercase title, then the content. */
export function Section({
  title,
  titleId,
  as: Heading = "h3",
  id,
  className,
  children,
}: {
  title: React.ReactNode;
  titleId: string;
  as?: "h2" | "h3";
  id?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={cx(styles.section, className)} id={id} aria-labelledby={titleId}>
      <Heading className={styles.title} id={titleId}>
        {title}
      </Heading>
      {children}
    </section>
  );
}
