"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { DotsIcon } from "@/components/ui/Icon/icons";
import { cx } from "@/lib/cx";
import styles from "./Menu.module.css";

type TriggerProps = {
  ref: React.RefObject<HTMLButtonElement | null>;
  "aria-haspopup": "menu";
  "aria-expanded": boolean;
  onClick: () => void;
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Renders the button that opens the menu; spread the given props onto it. */
  trigger: (props: TriggerProps) => React.ReactNode;
  className?: string;
  /** Extra classes for the popup, e.g. to change its offset. */
  popupClassName?: string;
  children: React.ReactNode;
  /** Shown under the items and outside the menu itself, which may hold nothing but items. */
  footer?: React.ReactNode;
};

/** The items the arrows move between: a menu may hide some at this width. */
const menuItems = (popup: HTMLElement | null) =>
  Array.from(popup?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? []).filter(
    (el) => el.getClientRects().length > 0,
  );

/**
 * Menu button (WAI-ARIA pattern): opens on click, Enter or Space; arrows, Home and End move;
 * Escape, Tab or a click outside close it and return focus to the button.
 */
export function Menu({ open, onOpenChange, trigger, className, popupClassName, children, footer }: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const change = useRef(onOpenChange);
  useEffect(() => {
    change.current = onOpenChange;
  });

  useEffect(() => {
    if (!open) return;
    menuItems(popup.current)[0]?.focus();
    const onDoc = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) change.current(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  // Closed by choosing something: the focused item is hidden with the menu, so its button takes the focus.
  useLayoutEffect(() => {
    if (!open && popup.current?.contains(document.activeElement)) button.current?.focus();
  }, [open]);

  // An item that replaces the others, such as "Do it another day", takes the focused one with it.
  useEffect(() => {
    if (open && document.activeElement === document.body) menuItems(popup.current)[0]?.focus();
  });

  function onKeyDown(e: React.KeyboardEvent) {
    const items = menuItems(popup.current);
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      change.current(false);
      button.current?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items.at((i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length)?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      items.at(e.key === "Home" ? 0 : -1)?.focus();
    }
  }

  return (
    <div className={cx(styles.wrap, className)} ref={wrap} data-open={open}>
      {trigger({ ref: button, "aria-haspopup": "menu", "aria-expanded": open, onClick: () => onOpenChange(!open) })}
      <div className={cx(styles.popup, popupClassName)} ref={popup} hidden={!open} onKeyDown={onKeyDown}>
        <div className={styles.list} role="menu">
          {children}
        </div>
        {footer}
      </div>
    </div>
  );
}

export type MenuAction = {
  label: React.ReactNode;
  icon?: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
};

/** The three-dot button that opens a row's menu. */
export function KebabButton(props: React.ComponentProps<"button">) {
  return (
    <button className={styles.kebab} type="button" {...props}>
      <DotsIcon />
    </button>
  );
}

/** The three-dot button of a row, and its actions. */
export function KebabMenu({
  label,
  actions,
  ...rest
}: { label: string; actions: MenuAction[] } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  return (
    <div className={styles.kebabMenu} ref={wrap}>
      <Menu
        popupClassName={styles.kebabPopup}
        open={open}
        onOpenChange={setOpen}
        trigger={(props) => <KebabButton aria-label={label} {...rest} {...props} />}
      >
        {actions.map(({ label: text, onClick, ...action }, i) => (
          <MenuItem
            key={i}
            {...action}
            onClick={() => {
              setOpen(false);
              wrap.current?.querySelector<HTMLButtonElement>("[aria-haspopup]")?.focus();
              onClick();
            }}
          >
            {text}
          </MenuItem>
        ))}
      </Menu>
    </div>
  );
}

/** One action in a Menu. `danger` marks destructive actions (also said in the words). */
export function MenuItem({
  icon,
  danger,
  className,
  children,
  type = "button",
  ...rest
}: { icon?: React.ReactNode; danger?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type={type}
      role="menuitem"
      tabIndex={-1}
      className={cx(styles.item, danger && styles.danger, className)}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}

/** One action in a Menu that goes to another page (a link, so it can also open in a new tab). */
export function MenuLink({
  icon,
  className,
  children,
  ...rest
}: { icon?: React.ReactNode } & React.ComponentProps<typeof Link>) {
  return (
    <Link role="menuitem" tabIndex={-1} className={cx(styles.item, className)} {...rest}>
      {icon}
      {children}
    </Link>
  );
}

/** One action in a Menu that uses a plain anchor (e.g. a file download like `.ics`). */
export function MenuAnchor({
  icon,
  className,
  children,
  ...rest
}: { icon?: React.ReactNode } & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a role="menuitem" tabIndex={-1} className={cx(styles.item, className)} {...rest}>
      {icon}
      {children}
    </a>
  );
}

/** A non-interactive heading block at the top of a Menu. */
export function MenuHeader({ children }: { children: React.ReactNode }) {
  return <div className={styles.header}>{children}</div>;
}
