import { cx } from "@/lib/cx";
import styles from "./Banner.module.css";

/** A short message on a tinted band: `warn` for advisories, `danger` for errors, `info` for neutral news. */
export function Banner({
  tone = "warn",
  className,
  children,
  ...rest
}: { tone?: "warn" | "danger" | "info" } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cx(styles.banner, styles[tone], className)} {...rest}>
      {children}
    </div>
  );
}
