"use client";

import { useRef, useState } from "react";
import { Menu, MenuHeader, MenuItem, MenuLink } from "@/components/ui/Menu/Menu";
import { initials, plural } from "@/lib/format";
import { Button } from "@/components/ui/Button/Button";
import { Modal } from "@/components/ui/Modal/Modal";
import { NEEDS_CONNECTION } from "@/lib/api";
import { useOnline } from "@/lib/connection";
import { forgetSavedTrips } from "@/lib/offline/device";
import { outbox, useWaitingCount } from "@/lib/outbox-client";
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
  const [asking, setAsking] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const online = useOnline();
  const waiting = useWaitingCount();

  // Signing out leaves nothing of this person on the device.
  async function leave() {
    await Promise.all([forgetSavedTrips(), outbox.clear()]);
    form.current?.requestSubmit();
  }

  return (
    <>
      <form ref={form} action={signOut} hidden />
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
        <MenuItem
          disabled={!online}
          onClick={() => {
            setOpen(false);
            if (waiting) setAsking(true);
            else void leave();
          }}
        >
          Sign out{online ? null : <span className={styles.email}>{NEEDS_CONNECTION}</span>}
        </MenuItem>
      </Menu>
      {asking ? (
        <Modal title="Sign out?" onClose={() => setAsking(false)}>
          <p>{waiting === 1 ? "1 change has" : `${waiting} changes have`} not been sent. Sign out anyway?</p>
          <Button onClick={() => void leave()}>Sign out anyway</Button>
        </Modal>
      ) : null}
    </>
  );
}
