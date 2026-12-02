"use client";

import { useState } from "react";
import { Menu, MenuHeader, MenuItem, MenuLink } from "@/components/ui/Menu/Menu";
import { initials, plural } from "@/lib/format";
import { clearOfflineTripCache } from "@/lib/offline-cache";
import styles from "./AccountMenu.module.css";

type Props = {
  name: string;
  email: string;
  ownedCount: number;
  sharedCount: number;
  signOut: () => Promise<void>;
};

/** ACCESS-10: account menu showing identity summary, Settings link, and Sign out. */
export function AccountMenu({ name, email, ownedCount, sharedCount, signOut }: Props) {
  const [open, setOpen] = useState(false);

  return (
    <Menu
      open={open}
      onOpenChange={setOpen}
      trigger={({ ref, ...props }) => (
        <button ref={ref} className={styles.avatar} type="button" aria-label="Account menu" {...props}>
          {initials(name)}
        </button>
      )}
    >
      <MenuHeader>
        <b>{name}</b>
        {email ? <span className={styles.email}>{email}</span> : null}
        <span className="mono">
          Owner of {plural(ownedCount, "trip")} · invited to {sharedCount}
        </span>
      </MenuHeader>
      <MenuLink href="/settings" onClick={() => setOpen(false)}>
        Settings
      </MenuLink>
      <form action={signOut} onSubmit={() => void clearOfflineTripCache()}>
        <MenuItem type="submit" onClick={() => void clearOfflineTripCache()}>
          Sign out
        </MenuItem>
      </form>
    </Menu>
  );
}
