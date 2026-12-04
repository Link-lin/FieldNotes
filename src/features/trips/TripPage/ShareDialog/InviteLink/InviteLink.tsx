"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button } from "@/components/ui/Button/Button";
import { Field } from "@/components/ui/Field/Field";
import { ROLE_LABEL, ROLE_YOU_CAN } from "@/shared/roles";
import { CopyIcon } from "@/components/ui/Icon/icons";
import type { InvitationDelivery, Role } from "@/shared/dto";
import { instantDate } from "@/lib/format";
import styles from "./InviteLink.module.css";

/** `name` is the address an email invitation was made for, or the label of an invitation by link. */
type Props = { tripTitle: string; name: string; byLink: boolean; role: Role; url: string; expiresAt: string };
type LinkProps = Props & {
  /** Whether the server emailed the invitation. When it didn't (off or failed), the owner sends the message. */
  delivery: InvitationDelivery;
  /** Called when the message is copied, by the button or by the keyboard. */
  onCopied: () => void;
};

export function inviteMessage({ tripTitle, name, byLink, role, url, expiresAt }: Props): string {
  return [
    `I've shared my trip "${tripTitle}" with you on Field Notes. ${ROLE_YOU_CAN[role]}`,
    "",
    byLink ? "Open this link and sign in with Google:" : `Open this link and sign in with Google as ${name}:`,
    url,
    "",
    `${byLink ? "The link works once, for whoever opens it first" : "The link works for one Google account"}, and expires on ${instantDate(expiresAt)}.`,
  ].join("\n");
}

/** ACCESS-3/11: the new invitation link, shown once in the dialog that created it. */
export function InviteLink({ onCopied, delivery, ...props }: LinkProps) {
  const message = inviteMessage(props);
  const id = useId();
  const [copied, setCopied] = useState<"idle" | "copied" | "manual">("idle");
  const text = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const sent = delivery === "sent";
  const role = ROLE_LABEL[props.role].toLowerCase();
  const expires = instantDate(props.expiresAt);

  useEffect(() => {
    (sent ? box.current : box.current?.querySelector<HTMLElement>("[data-copy-invite]"))?.focus();
  }, [sent]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(message);
      setCopied("copied");
      onCopied();
    } catch {
      text.current?.select();
      setCopied("manual");
    }
  }

  const copyMessage = (
    <>
      <Field label="Message to send" htmlFor={`${id}-message`}>
        <textarea
          id={`${id}-message`}
          ref={text}
          className={styles.message}
          readOnly
          rows={7}
          value={message}
          onFocus={(e) => e.currentTarget.select()}
          onCopy={onCopied}
        />
      </Field>
      <div className={styles.row}>
        <Button data-copy-invite onClick={() => void copy()}>
          <CopyIcon /> Copy message
        </Button>
        <span role="status" className="muted">
          {copied === "copied"
            ? "Copied."
            : copied === "manual"
              ? "Couldn't copy automatically. The message is selected; copy it with your keyboard."
              : ""}
        </span>
      </div>
    </>
  );

  return (
    <div
      ref={box}
      className={styles.box}
      role="group"
      aria-labelledby={`${id}-title`}
      tabIndex={sent ? -1 : undefined}
      data-invite-link
      data-delivery={delivery}
    >
      <p id={`${id}-title`} className={styles.title}>
        {props.byLink ? "Link for" : sent ? "Invitation emailed to" : "Invitation for"} {props.name} as {role}
      </p>
      {delivery === "failed" ? (
        <Banner tone="warn" role="alert">
          The email couldn&apos;t be sent, but the invitation is saved. Copy the message below and send it yourself.
        </Banner>
      ) : null}
      {sent ? (
        <>
          <p className="note">
            The link in it works for one Google account and expires on {expires}. If it doesn&apos;t arrive, ask them to
            check their spam folder, or send a new link from the list below.
          </p>
          <details className={styles.fallback}>
            <summary>Copy the message to send it yourself</summary>
            <div className={styles.fallbackBody}>{copyMessage}</div>
          </details>
        </>
      ) : (
        <>
          <p className="note">
            {props.byLink
              ? `Send this message to ${props.name} yourself. The link works once: whoever opens it first joins as ${role}. `
              : delivery === "off"
                ? "This server isn't set up to send email, so copy this message and send it yourself. "
                : ""}
            This is the only time the link is shown. It expires on {expires}.
          </p>
          {copyMessage}
        </>
      )}
    </div>
  );
}
