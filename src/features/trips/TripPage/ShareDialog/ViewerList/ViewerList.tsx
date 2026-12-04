"use client";

import { useEffect, useRef, useState } from "react";
import type { InvitationDTO, InvitationStatus, Role } from "@/shared/dto";
import { ROLE_HELP, ROLE_LABEL, ROLES } from "@/shared/roles";
import { Button } from "@/components/ui/Button/Button";
import { Field, FormError } from "@/components/ui/Field/Field";
import { Tag } from "@/components/ui/Tag/Tag";
import { api } from "@/lib/api";
import { instantDate } from "@/lib/format";
import styles from "./ViewerList.module.css";

export type IssueResult = { ok: true } | { ok: false; message: string; onField: boolean };

const LABEL: Record<InvitationStatus, string> = {
  pending: "Invited",
  accepted: "Has access",
  expired: "Link expired",
  revoked: "Revoked",
};

function detail(e: InvitationDTO): string {
  if (e.status === "pending" || e.status === "expired") {
    return e.expiresAt ? `${e.status === "pending" ? "Link expires" : "Link expired"} ${instantDate(e.expiresAt)}` : "";
  }
  if (e.status === "accepted") {
    const when = e.acceptedAt ? `Joined ${instantDate(e.acceptedAt)}` : "Joined";
    return e.label !== null ? `${when} as ${e.joinedAs ?? "someone"}` : when;
  }
  return e.revokedAt ? `Access revoked ${instantDate(e.revokedAt)}` : "Access revoked";
}

/** ACCESS-5/6/11: people a trip is shared with and their invitations. */
export function ViewerList({
  tripId,
  entries,
  canEmail,
  onNewLink,
  onRoleChanged,
  onRevoked,
}: {
  tripId: string;
  entries: InvitationDTO[];
  canEmail: boolean;
  onNewLink: (entry: InvitationDTO) => Promise<IssueResult>;
  onRoleChanged: (entry: InvitationDTO) => void;
  onRevoked: (id: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ id: string; kind: "revoke" | "promote" } | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  const refocus = useRef<string | null>(null);

  useEffect(() => {
    if (confirm) document.querySelector<HTMLElement>(`[data-confirm-${confirm.kind}="${confirm.id}"]`)?.focus();
  }, [confirm]);

  useEffect(() => {
    const id = refocus.current;
    const target = id ? document.querySelector<HTMLElement>(`[data-entry="${id}"] button:not([disabled])`) : null;
    if (target) {
      target.focus();
      refocus.current = null;
    }
  }, [entries]);

  if (!entries.length) return <p className="muted">The trip isn&apos;t shared with anyone yet.</p>;

  async function setRole(e: InvitationDTO, role: Role) {
    setConfirm(null);
    if (role === e.role) return;
    setBusy(e.id);
    setError(null);
    const r = await api<InvitationDTO>("PATCH", `/api/trips/${tripId}/invitations/${e.id}`, { role });
    setBusy(null);
    if (!r.ok) return setError({ id: e.id, message: r.message });
    onRoleChanged(r.data);
  }

  async function revoke(e: InvitationDTO) {
    if (e.status === "accepted" && !(confirm?.id === e.id && confirm.kind === "revoke")) {
      return setConfirm({ id: e.id, kind: "revoke" });
    }
    setBusy(e.id);
    setError(null);
    const r = await api<void>("DELETE", `/api/trips/${tripId}/invitations/${e.id}`);
    setBusy(null);
    setConfirm(null);
    if (!r.ok) return setError({ id: e.id, message: r.message });
    refocus.current = e.id;
    onRevoked(e.id);
  }

  return (
    <ul className={styles.list}>
      {entries.map((e) => {
        const who = e.email ?? e.label ?? "Someone";
        const emailed = canEmail && e.email !== null;
        const disabled = busy === e.id;
        const activeConfirm = confirm?.id === e.id ? confirm.kind : null;
        return (
          <li key={e.id} className={styles.row} data-entry={e.id} data-status={e.status}>
            <div className={styles.who}>
              <span className={styles.email}>{who}</span>
              <span className={styles.meta}>
                {e.email === null ? <Tag tone="plain">Link</Tag> : null}
                <Tag tone={e.status === "accepted" ? "soft" : "plain"}>{LABEL[e.status]}</Tag>
                <span>{detail(e)}</span>
              </span>
            </div>
            {e.status !== "revoked" ? (
              <Field
                label={<span className="visually-hidden">Role for {who}</span>}
                htmlFor={`role-${e.id}`}
                className={styles.role}
              >
                <select
                  id={`role-${e.id}`}
                  value={e.role}
                  disabled={disabled}
                  onChange={(ev) => {
                    const role = ev.target.value as Role;
                    if (role === "owner" && e.role !== "owner") setConfirm({ id: e.id, kind: "promote" });
                    else void setRole(e, role);
                  }}
                >
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <span className={styles.was}>Was {ROLE_LABEL[e.role].toLowerCase()}</span>
            )}
            {activeConfirm ? (
              <div
                className={styles.actions}
                role="group"
                aria-label={activeConfirm === "promote" ? `Make ${who} an owner` : `Revoke access for ${who}`}
              >
                <span className={styles.ask}>
                  {activeConfirm === "promote" ? `${ROLE_HELP.owner} Make ${who} an owner?` : "Revoke their access?"}
                </span>
                <Button
                  variant="dangerFill"
                  data-confirm-promote={activeConfirm === "promote" ? e.id : undefined}
                  data-confirm-revoke={activeConfirm === "revoke" ? e.id : undefined}
                  disabled={disabled}
                  onClick={() => void (activeConfirm === "promote" ? setRole(e, "owner") : revoke(e))}
                >
                  {activeConfirm === "promote" ? "Make owner" : "Revoke access"}
                </Button>
                <Button variant="quiet" disabled={disabled} onClick={() => setConfirm(null)}>
                  {activeConfirm === "promote" ? "Cancel" : "Keep"}
                </Button>
              </div>
            ) : (
              <div className={styles.actions}>
                {e.status !== "accepted" ? (
                  <Button
                    variant="quiet"
                    disabled={disabled}
                    onClick={async () => {
                      setBusy(e.id);
                      setError(null);
                      const r = await onNewLink(e);
                      setBusy(null);
                      if (!r.ok) setError({ id: e.id, message: r.message });
                    }}
                    aria-label={`${emailed ? "Send new link to" : "Create new link for"} ${who}`}
                  >
                    {emailed ? "Send new link" : "Create new link"}
                  </Button>
                ) : null}
                {e.status === "pending" || e.status === "accepted" ? (
                  <Button
                    variant="danger"
                    disabled={disabled}
                    onClick={() => void revoke(e)}
                    aria-label={`Revoke ${who}`}
                  >
                    Revoke
                  </Button>
                ) : null}
              </div>
            )}
            {error?.id === e.id ? <FormError className={styles.error}>{error.message}</FormError> : null}
          </li>
        );
      })}
    </ul>
  );
}
