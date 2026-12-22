"use client";

import { useEffect, useRef, useState } from "react";
import type { InvitationDelivery, InvitationDTO, InvitationLinkDTO, Role, TripDetailDTO } from "@/shared/dto";
import { ROLE_HELP, ROLE_LABEL, ROLES } from "@/shared/roles";
import { Banner } from "@/components/ui/Banner/Banner";
import { SegmentedControl } from "@/components/ui/SegmentedControl/SegmentedControl";
import { Button } from "@/components/ui/Button/Button";
import { Field, FormError } from "@/components/ui/Field/Field";
import { SidePanel } from "@/components/ui/SidePanel/SidePanel";
import { api } from "@/lib/api";
import { focusById, focusSoon } from "@/lib/dom";
import { InviteLink } from "./InviteLink/InviteLink";
import { ViewerList, type IssueResult } from "./ViewerList/ViewerList";
import styles from "./ShareDialog.module.css";

type Props = {
  trip: TripDetailDTO["trip"];
  canEmail: boolean;
  open: boolean;
  triggerSelector?: string | null;
  guardRef?: React.RefObject<(() => boolean) | null>;
  onClose: () => void;
  onExited: () => void;
};

type Shown = {
  id: string;
  name: string;
  byLink: boolean;
  role: Role;
  url: string;
  expiresAt: string;
  delivery: InvitationDelivery;
  copied: boolean;
};

type Issue =
  | { kind: "email"; email: string; role: Role }
  | { kind: "link"; label: string; role: Role }
  | { kind: "renew"; entry: InvitationDTO };

function upsert(list: InvitationDTO[], add: InvitationDTO[]): InvitationDTO[] {
  let out = list;
  for (const entry of add) {
    out = out.some((e) => e.id === entry.id) ? out.map((e) => (e.id === entry.id ? entry : e)) : [...out, entry];
  }
  return out;
}

/** ACCESS-3/5/8/11: sharing panel for trip owners. */
export function ShareDialog({ trip, canEmail, open, triggerSelector, guardRef, onClose, onExited }: Props) {
  const [entries, setEntries] = useState<InvitationDTO[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<"email" | "link">("email");
  const [email, setEmail] = useState("");
  const [label, setLabel] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [links, setLinks] = useState<Shown[]>([]);
  const [confirmClose, setConfirmClose] = useState(false);
  const issuedDuringLoad = useRef(new Map<string, InvitationDTO>());
  const [loads, setLoads] = useState(0);

  const reload = () => {
    setLoadError(null);
    setLoads((n) => n + 1);
  };

  useEffect(() => {
    let live = true;
    const issued = issuedDuringLoad.current;
    issued.clear();
    void api<InvitationDTO[]>("GET", `/api/trips/${trip.id}/invitations`).then((r) => {
      if (!live) return;
      if (r.ok) setEntries(upsert(r.data, [...issued.values()]));
      else setLoadError(r.message);
      issued.clear();
    });
    return () => {
      live = false;
    };
  }, [trip.id, loads]);

  async function issue(what: Issue): Promise<IssueResult> {
    const r =
      what.kind === "renew"
        ? await api<InvitationLinkDTO>("POST", `/api/trips/${trip.id}/invitations/${what.entry.id}/link`)
        : await api<InvitationLinkDTO>(
            "POST",
            `/api/trips/${trip.id}/invitations`,
            what.kind === "email" ? { email: what.email, role: what.role } : { label: what.label, role: what.role },
          );
    if (!r.ok) {
      const field = r.fields.find((f) => f.path === "email" || f.path === "label");
      return { ok: false, message: field?.message ?? r.message, onField: Boolean(field) };
    }
    const entry = r.data.invitation;
    issuedDuringLoad.current.set(entry.id, entry);
    setEntries((list) => upsert(list ?? [], [entry]));
    const link: Shown = {
      id: entry.id,
      name: entry.email ?? entry.label ?? "",
      byLink: entry.email === null,
      role: entry.role,
      url: r.data.invitationUrl,
      expiresAt: r.data.expiresAt,
      delivery: r.data.delivery,
      copied: r.data.delivery === "sent",
    };
    setLinks((all) => [link, ...all.filter((l) => l.id !== entry.id)]);
    setConfirmClose(false);
    return { ok: true };
  }

  const renew = (entry: InvitationDTO) =>
    issue(entry.email !== null ? { kind: "email", email: entry.email, role: entry.role } : { kind: "renew", entry });

  const isEmail = mode === "email";
  const fieldId = isEmail ? "share-email" : "share-label";

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFieldError(null);
    setFormError(null);
    if (isEmail ? !email.trim() : !label.trim()) {
      setFieldError(
        isEmail
          ? "Enter the email address of the person you want to invite."
          : "Give the person a name or note, like Mei on WeChat.",
      );
      return focusById(fieldId);
    }
    setCreating(true);
    const r = await issue(isEmail ? { kind: "email", email, role } : { kind: "link", label, role });
    setCreating(false);
    if (r.ok) return isEmail ? setEmail("") : setLabel("");
    if (r.onField) {
      setFieldError(r.message);
      focusById(fieldId);
    } else setFormError(r.message);
  }

  const uncopied = links.filter((l) => !l.copied);
  const requestClose = () => (uncopied.length && !confirmClose ? setConfirmClose(true) : onClose());

  useEffect(() => {
    if (confirmClose) focusSoon("[data-close-anyway]");
  }, [confirmClose]);

  useEffect(() => {
    if (!guardRef) return;
    guardRef.current = () => {
      if (!uncopied.length || confirmClose) return true;
      setConfirmClose(true);
      return false;
    };
    return () => {
      guardRef.current = null;
    };
  });

  const submitLabel =
    mode === "link"
      ? creating
        ? "Creating…"
        : "Create link"
      : creating
        ? canEmail
          ? "Sending…"
          : "Creating…"
        : canEmail
          ? "Send invitation"
          : "Create invitation";

  return (
    <SidePanel
      open={open}
      onClose={requestClose}
      onExited={onExited}
      label="Share this trip"
      closeLabel="Close sharing"
      triggerSelector={triggerSelector ?? "[data-share-trip]"}
      bar={<span className={styles.barTitle}>Share this trip</span>}
      notices={
        confirmClose && uncopied.length ? (
          <Banner tone="warn" role="alert" className={styles.closeWarning}>
            <span>
              You haven&apos;t copied the link for {uncopied.map((l) => l.name).join(", ")}. It can&apos;t be shown
              again; you would need to create a new link.
            </span>
            <span className={styles.closeActions}>
              <Button variant="quiet" onClick={() => setConfirmClose(false)}>
                Keep open
              </Button>
              <Button variant="danger" data-close-anyway onClick={onClose}>
                Close anyway
              </Button>
            </span>
          </Banner>
        ) : null
      }
      footer={
        <Button variant="quiet" onClick={requestClose}>
          Done
        </Button>
      }
    >
      <div className={styles.seen}>
        <p>Everyone you invite sees the whole trip, including prices, exact places and booking references.</p>
        <details>
          <summary>What they can see and do</summary>
          <p>
            They see all events, place names, map links and exact pinned positions, planned prices, recorded paid
            amounts, booking status, confirmation references, links, checklist items, and saved ideas. You can&apos;t
            share only part of a trip. They sign in with Google.
          </p>
          <ul>
            {ROLES.map((r) => (
              <li key={r}>
                <b>{ROLE_LABEL[r]}:</b> {ROLE_HELP[r]}
              </li>
            ))}
          </ul>
        </details>
      </div>

      <form className={styles.invite} onSubmit={onSubmit} noValidate>
        <SegmentedControl
          mode="radio"
          size="md"
          stretch="always"
          aria-label="How they will join"
          className={styles.mode}
          value={mode}
          onChange={(val) => {
            setMode(val);
            setFieldError(null);
          }}
          options={[
            { value: "email", label: "By email" },
            { value: "link", label: "By link" },
          ]}
        />
        <Field
          label={isEmail ? "Invite by email" : "Name or note"}
          htmlFor={fieldId}
          hint={
            isEmail
              ? "Gmail addresses match even if the dots, a +tag or googlemail.com differ."
              : "Only you see this. A link also reaches someone without an email, such as a WeChat contact."
          }
          hintId={`${fieldId}-hint`}
          error={fieldError}
          errorId={`${fieldId}-error`}
          className={styles.email}
        >
          <input
            id={fieldId}
            type={isEmail ? "email" : "text"}
            autoComplete="off"
            spellCheck={isEmail ? false : undefined}
            maxLength={isEmail ? undefined : 80}
            value={isEmail ? email : label}
            onChange={(e) => (isEmail ? setEmail(e.target.value) : setLabel(e.target.value))}
            placeholder={isEmail ? "sam@example.com" : "Mei, on WeChat"}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={fieldError ? `${fieldId}-error` : `${fieldId}-hint`}
          />
        </Field>
        <Field
          label="Can"
          htmlFor="share-role"
          hint={ROLE_HELP[role]}
          hintId="share-role-hint"
          className={styles.roleField}
        >
          {/* The button sits beside the choice it sends, and lines up with it. */}
          <div className={styles.roleRow}>
            <select
              id="share-role"
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
              aria-describedby="share-role-hint"
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABEL[r]}
                </option>
              ))}
            </select>
            <Button variant="fill" type="submit" disabled={creating}>
              {submitLabel}
            </Button>
          </div>
        </Field>
      </form>
      {mode === "link" ? (
        <p className="note">
          Whoever opens the link first joins as {ROLE_LABEL[role].toLowerCase()}, whoever they are, so send it only to
          the person you mean. It works once and expires in seven days. You can revoke it afterwards.
        </p>
      ) : null}
      {formError ? <FormError>{formError}</FormError> : null}

      {links.map((l) => (
        <InviteLink
          key={l.url}
          tripTitle={trip.title}
          name={l.name}
          byLink={l.byLink}
          role={l.role}
          url={l.url}
          expiresAt={l.expiresAt}
          delivery={l.delivery}
          onCopied={() => setLinks((all) => all.map((x) => (x.url === l.url ? { ...x, copied: true } : x)))}
        />
      ))}

      <section className={styles.people} aria-labelledby="share-people">
        <h3 id="share-people" className={styles.heading}>
          People and invitations
        </h3>
        <p className="note">
          {trip.primaryOwner
            ? "You created this trip and are always an owner."
            : trip.creatorGone
              ? "The person who created this trip has deleted their account. A trip always keeps at least one owner."
              : `${trip.ownerName ?? "Someone else"} created this trip and is always an owner.`}
        </p>
        {loadError ? (
          <div className={styles.loadError}>
            <FormError>{loadError}</FormError>
            <Button variant="quiet" onClick={reload}>
              Try again
            </Button>
          </div>
        ) : entries === null ? (
          <p className="muted" role="status">
            Loading…
          </p>
        ) : (
          <ViewerList
            entries={entries}
            canEmail={canEmail}
            onNewLink={renew}
            onRoleChanged={(entry) => {
              setEntries((list) => upsert(list ?? [], [entry]));
              setLinks((all) => all.map((l) => (l.id === entry.id ? { ...l, role: entry.role } : l)));
            }}
            onRevoked={(id) => {
              setLinks((all) => all.filter((l) => l.id !== id));
              reload();
            }}
            tripId={trip.id}
          />
        )}
      </section>
    </SidePanel>
  );
}
