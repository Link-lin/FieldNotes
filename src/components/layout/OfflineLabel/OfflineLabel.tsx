"use client";

import { usePathname } from "next/navigation";
import { useState } from "react";
import { WifiOffIcon } from "@/components/ui/Icon/icons";
import { Menu, MenuHeader, MenuItem } from "@/components/ui/Menu/Menu";
import { connection, useOnline } from "@/lib/connection";
import { cx } from "@/lib/cx";
import { clockTime, plural } from "@/lib/format";
import { useSaveState } from "@/lib/offline/save";
import { outbox, useWaitingCount } from "@/lib/outbox-client";
import styles from "./OfflineLabel.module.css";

/**
 * TRIP-13: the small "Offline", and behind it what that means here. Nothing while connected. `quiet` is plain text, for
 * a place among other facts.
 */
export function OfflineLabel({ className, quiet }: { className?: string; quiet?: boolean }) {
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const tripId = /^\/trips\/([^/]+)/.exec(usePathname() ?? "")?.[1] ?? "";
  const { savedAt } = useSaveState(tripId);
  const waiting = useWaitingCount();
  if (online) return null;
  return (
    <span className={cx(styles.wrap, className)} data-print-hide>
      <Menu
        open={open}
        onOpenChange={setOpen}
        popupClassName={styles.popup}
        trigger={({ ref, ...props }) => (
          <button ref={ref} type="button" className={quiet ? styles.quiet : styles.label} data-offline-label {...props}>
            <WifiOffIcon />
            Offline
          </button>
        )}
      >
        <MenuHeader>
          <span>
            {savedAt ? `Saved on this device at ${clockTime(savedAt)}. ` : null}
            You can still move, skip and add events.{" "}
            {waiting ? `${plural(waiting, "change")} will be sent when you are back online.` : null}
          </span>
        </MenuHeader>
        <MenuItem
          onClick={() => {
            setOpen(false);
            void connection.check().then((reached) => (reached ? outbox.retry() : undefined));
          }}
        >
          Try again
        </MenuItem>
      </Menu>
    </span>
  );
}
