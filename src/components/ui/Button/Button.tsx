import Link from "next/link";
import { cx } from "@/lib/cx";
import styles from "./Button.module.css";

export type ButtonVariant = "outline" | "fill" | "quiet" | "danger" | "dangerFill" | "link";
type Look = { variant?: ButtonVariant; size?: "md" | "lg"; block?: boolean };

function classes({ variant = "outline", size = "md", block }: Look, extra?: string) {
  return cx(styles.button, styles[variant], size === "lg" && styles.lg, block && styles.block, extra);
}

/** The app's button. `outline` is the default pill; `link` looks like a text link. */
export function Button({
  variant,
  size,
  block,
  className,
  type = "button",
  ref,
  ...rest
}: Look & React.ComponentProps<"button">) {
  return <button ref={ref} type={type} className={classes({ variant, size, block }, className)} {...rest} />;
}

type LinkProps = Look &
  Omit<React.ComponentProps<"a">, "href"> & {
    href: string;
    external?: boolean;
    /** Use a plain <a> for server redirects (such as OAuth flows) instead of Next.js client routing. */
    native?: boolean;
  };

/** A link that looks like a Button. `external` opens in a new tab without sharing the opener. */
export function ButtonLink({ variant, size, block, className, href, external, native, ref, ...rest }: LinkProps) {
  const cls = classes({ variant, size, block }, className);
  if (external) return <a ref={ref} className={cls} href={href} target="_blank" rel="noopener noreferrer" {...rest} />;
  if (native) return <a ref={ref} className={cls} href={href} {...rest} />;
  return <Link ref={ref} className={cls} href={href} {...rest} />;
}
