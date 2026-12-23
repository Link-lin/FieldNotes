"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { ItemOutcome, ItemType, LatLon, PlanItemDTO, TripDetailDTO, TripMemberSummaryDTO } from "@/shared/dto";
import type { OpeningHoursDTO } from "@/shared/opening-hours";
import { isAiDraft } from "@/shared/drafts";
import { providerLabel } from "@/shared/map-links";
import { dateRange } from "@/shared/time";
import { AskAiButton } from "@/components/ui/AskAiButton/AskAiButton";
import { Banner } from "@/components/ui/Banner/Banner";
import { Button, ButtonLink } from "@/components/ui/Button/Button";
import { CheckIcon, CopyIcon, DotsIcon, TrashIcon, ShowIcon, BackIcon, ForwardIcon } from "@/components/ui/Icon/icons";
import { Menu, MenuItem } from "@/components/ui/Menu/Menu";
import { FormError } from "@/components/ui/Field/Field";
import { Modal, ModalActions } from "@/components/ui/Modal/Modal";
import { PanelNotice, SidePanel } from "@/components/ui/SidePanel/SidePanel";
import { Tag } from "@/components/ui/Tag/Tag";
import { useOnline } from "@/lib/connection";
import { focusSoon } from "@/lib/dom";
import { fmtDay, TYPE_LABEL } from "@/lib/format";
import { PanelEdits, usePanelEdits } from "@/lib/use-inline-field";
import { useUnsent } from "@/lib/unsent";
import { NeedsConnection } from "@/components/ui/NeedsConnection/NeedsConnection";
import { DayItems, OutcomeItems } from "../EventMenu/EventMenu";
import { canShowCard, ShowCard } from "../ShowCard/ShowCard";
import { StopNumber } from "../StopNumber/StopNumber";
import { dayTag, eventTimeText } from "../trip-days";
import { EventMap } from "./EventMap/EventMap";
import { EventProperties } from "./EventProperties/EventProperties";
import { EventTitle } from "./EventTitle/EventTitle";
import { FlightSection } from "./FlightSection/FlightSection";
import { NewEvent } from "./NewEvent/NewEvent";
import { NotesEditor, type NotesEditorHandle } from "./NotesEditor/NotesEditor";
import { PlaceSection } from "./PlaceSection/PlaceSection";
import { WhenSection } from "./WhenSection/WhenSection";
import { bookingForType, saveEventFields } from "./event-edit";
import type { QuickAddPrefill } from "../TripPage/DaySection/QuickAddRow/QuickAddRow";
import styles from "./EventPanel.module.css";

export type PanelGuard = (proceed?: () => void) => boolean;

type Props = {
  trip: TripDetailDTO["trip"];
  item: PlanItemDTO | null;
  defaultDate?: string;
  addPrefill?: QuickAddPrefill | null;
  open: boolean;
  gone?: boolean;
  canEdit: boolean;
  num: number | null;
  mapsKey: string | null;
  fallbackCenter?: LatLon | null;
  vectorTileUrl?: string;
  vectorGlyphsUrl?: string;
  prev: PlanItemDTO | null;
  next: PlanItemDTO | null;
  onGo: (item: PlanItemDTO) => void;
  onClose: () => void;
  onExited: () => void;
  onSaved: (item: PlanItemDTO) => void;
  onCreated?: (item: PlanItemDTO) => void;
  onNotesSaved: (item: PlanItemDTO) => void;
  onDuplicate?: (item: PlanItemDTO) => void;
  onDelete?: (item: PlanItemDTO) => void;
  onOutcome?: (item: PlanItemDTO, outcome: ItemOutcome | null) => void;
  onMoveToDay?: (item: PlanItemDTO, date: string | null) => void;
  onAskAi?: (item: PlanItemDTO) => void;
  placeLookup?: boolean;
  openingHours: OpeningHoursDTO;
  onReview?: (item: PlanItemDTO, reviewed: boolean) => Promise<PlanItemDTO | null>;
  defaultCurrency: string;
  recentCurrencies: string[];
  members?: readonly TripMemberSummaryDTO[];
  currentUserId?: string;
  focusTitle?: boolean;
  presentation?: "panel" | "dock" | "page";
  className?: string;
  triggerSelector?: string;
  guardRef?: React.RefObject<PanelGuard | null>;
};

/** TRIP-9, TRIP-10: event panel or phone page for viewing and editing an itinerary item or creating one. */
export function EventPanel(props: Props) {
  const { trip, item, open, gone = false, canEdit: mayEdit, presentation = "panel", guardRef } = props;
  const canEdit = mayEdit && !gone;
  const isNew = item === null;
  const ref = useRef<HTMLElement>(null);
  const notesRef = useRef<NotesEditorHandle>(null);
  const leaving = useRef(false);
  const titleId = useId();
  const formId = useId();
  const edits = usePanelEdits();
  const newDirty = useRef(false);
  const [creating, setCreating] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const [unsavedExit, setUnsavedExit] = useState<(() => void) | null>(null);
  const [reviewedHere, setReviewedHere] = useState<string | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pickingDay, setPickingDay] = useState(false);
  const [showing, setShowing] = useState(false);
  if (!menuOpen && pickingDay) setPickingDay(false);
  const online = useOnline();
  const unsent = useUnsent();
  const [typeAcross, setTypeAcross] = useState<ItemType | null>(null);
  const [typeError, setTypeError] = useState<string | null>(null);
  const [typeBusy, setTypeBusy] = useState(false);

  const isDirty = () => (isNew ? newDirty.current : edits.dirty());
  const latestSaved = useRef<PlanItemDTO | null>(null);
  const remember = (saved: PlanItemDTO) => {
    if (!latestSaved.current || latestSaved.current.id !== saved.id || saved.version > latestSaved.current.version)
      latestSaved.current = saved;
  };
  const freshest = (...candidates: Array<PlanItemDTO | null | undefined>): PlanItemDTO | null =>
    [item, latestSaved.current, ...candidates]
      .filter((c): c is PlanItemDTO => !!c && c.id === item?.id)
      .sort((a, b) => b.version - a.version)[0] ?? item;
  const onSaved = (saved: PlanItemDTO) => {
    remember(saved);
    props.onSaved(saved);
  };

  useEffect(() => {
    if (discard || unsavedExit) ref.current?.querySelector<HTMLElement>("[data-discard-keep]")?.focus();
  }, [discard, unsavedExit]);

  const focusTitle = presentation === "page" && props.focusTitle;
  useEffect(() => {
    if (focusTitle) ref.current?.querySelector<HTMLElement>("#ev-title")?.focus();
  }, [focusTitle]);

  useEffect(() => {
    if (!guardRef) return;
    guardRef.current = (proceed?: () => void) => {
      if (!edits.busy() && !isDirty() && !notesRef.current?.pending()) return true;
      if (proceed) void leave(() => proceed());
      else requestClose();
      return false;
    };
    return () => {
      guardRef.current = null;
    };
  });

  async function leave(action: (fresh: PlanItemDTO | null) => void, askedAboutChanges = false) {
    if (leaving.current) return;
    if (!edits.busy() && (askedAboutChanges || !isDirty()) && !notesRef.current?.pending()) {
      action(freshest());
      return;
    }
    leaving.current = true;
    if (edits.busy()) {
      setWaiting(true);
      await edits.settle();
    }
    if (!askedAboutChanges && isDirty()) {
      leaving.current = false;
      setWaiting(false);
      setDiscard(() => () => void leave(action, true));
      return;
    }
    let notes: Awaited<ReturnType<NotesEditorHandle["flush"]>> = { ok: true };
    if (notesRef.current?.pending()) {
      setWaiting(true);
      notes = await notesRef.current.flush();
    }
    leaving.current = false;
    setWaiting(false);
    if (notes.ok === false) {
      setUnsavedExit(() => () => action(freshest()));
      return;
    }
    action(freshest(notes.item));
  }

  function requestClose() {
    if (creating) return;
    if (unsavedExit) return setUnsavedExit(null);
    if (discard) return setDiscard(null);
    void leave(() => props.onClose());
  }

  function go(to: PlanItemDTO) {
    void leave(() => {
      props.onGo(to);
      focusSoon(() => {
        const panel = ref.current;
        if (!panel || panel.contains(document.activeElement)) return null;
        return (
          ["[data-step]:not([disabled])", "[data-panel-close]"]
            .map((q) => panel.querySelector<HTMLElement>(q))
            .find(Boolean) ?? null
        );
      });
    });
  }

  async function review(reviewed: boolean) {
    if (!item || !props.onReview || reviewBusy) return;
    setReviewBusy(true);
    const saved = await props.onReview(item, reviewed);
    setReviewBusy(false);
    if (!saved) return;
    remember(saved);
    setReviewedHere(reviewed ? saved.id : null);
    focusSoon(
      () =>
        [...(ref.current?.querySelectorAll<HTMLElement>(reviewed ? "[data-review-undo]" : "[data-review]") ?? [])].find(
          (el) => el.getClientRects().length > 0,
        ) ?? null,
    );
  }

  async function changeTypeAcross() {
    if (!item || !typeAcross) return;
    setTypeBusy(true);
    setTypeError(null);
    const status = bookingForType(item.bookingStatus, typeAcross === "flight");
    const pending = saveEventFields(
      trip.id,
      item.id,
      { type: typeAcross, bookingStatus: status },
      { type: item.type, bookingStatus: item.bookingStatus },
      { confirmTypeChange: true },
    );
    edits.track(pending);
    const r = await pending;
    setTypeBusy(false);
    if (!r.ok) return setTypeError(r.message);
    setTypeAcross(null);
    onSaved(r.item);
  }

  const restoreEditorFocus = () =>
    focusSoon(
      () =>
        ref.current?.querySelector<HTMLElement>(
          'input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled])',
        ) ?? ref.current?.querySelector<HTMLElement>("[data-panel-close]"),
    );

  const promptAction = discard ?? unsavedExit;
  const promptConfig = discard
    ? { keep: "Keep editing", confirm: "Discard changes", body: "You have unsaved changes. Discard them?" }
    : {
        keep: "Stay",
        confirm: "Leave without saving",
        body: "Your notes haven't been saved. Stay to try again or copy them, or leave without them.",
      };
  const activePrompt = promptAction
    ? {
        ...promptConfig,
        onKeep: () => {
          (discard ? setDiscard : setUnsavedExit)(null);
          restoreEditorFocus();
        },
        onConfirm: () => {
          (discard ? setDiscard : setUnsavedExit)(null);
          if (discard) newDirty.current = false;
          promptAction();
        },
      }
    : null;

  const notices = (
    <>
      {activePrompt ? (
        <PanelNotice
          actions={
            <>
              <Button data-discard-keep variant="quiet" onClick={activePrompt.onKeep}>
                {activePrompt.keep}
              </Button>
              <Button variant="danger" onClick={activePrompt.onConfirm}>
                {activePrompt.confirm}
              </Button>
            </>
          }
        >
          {activePrompt.body}
        </PanelNotice>
      ) : null}
      {waiting ? (
        <p className={styles.waiting} role="status">
          Saving…
        </p>
      ) : null}
      {gone ? (
        <div className={styles.gone}>
          <Banner tone="info" role="status">
            This event was deleted elsewhere: in another tab or window, by someone you share the trip with, or by the AI
            planner.
          </Banner>
        </div>
      ) : null}
    </>
  );

  if (isNew) {
    return (
      <SidePanel
        open={open}
        onClose={requestClose}
        onExited={props.onExited}
        presentation={presentation}
        className={props.className}
        size="wide"
        label="Add to itinerary"
        closeLabel="Close without adding"
        closeDisabled={creating}
        triggerSelector={props.triggerSelector}
        initialFocus={() => ref.current?.querySelector<HTMLElement>("#ev-title") ?? null}
        panelRef={ref}
        bar={<span className={styles.barTitle}>Add to itinerary</span>}
        notices={notices}
        footer={
          <>
            <Button variant="quiet" onClick={requestClose} disabled={creating}>
              Cancel
            </Button>
            <Button variant="fill" type="submit" form={formId} disabled={creating}>
              {creating ? "Adding…" : "Add to itinerary"}
            </Button>
          </>
        }
      >
        <NewEvent
          key={`${props.defaultDate ?? ""}:${props.addPrefill?.title ?? ""}:${props.addPrefill?.localTime ?? ""}:${props.addPrefill?.type ?? ""}`}
          trip={trip}
          defaultDate={props.defaultDate ?? ""}
          prefill={props.addPrefill}
          defaultCurrency={props.defaultCurrency}
          recentCurrencies={props.recentCurrencies}
          placeLookup={props.placeLookup ?? false}
          fallbackCenter={props.fallbackCenter}
          vectorTileUrl={props.vectorTileUrl}
          vectorGlyphsUrl={props.vectorGlyphsUrl}
          formId={formId}
          onCreated={(saved) => {
            newDirty.current = false;
            props.onCreated?.(saved);
          }}
          onDirty={(dirty) => {
            newDirty.current = dirty;
          }}
          onBusy={setCreating}
        />
      </SidePanel>
    );
  }

  const day = item.timelineDate;
  const draft = isAiDraft(item);
  // Editing, copying and deleting need the server to have the event.
  const locked = !online || unsent.ids.has(item.id);
  const reviewControl =
    !canEdit || !props.onReview ? null : draft ? (
      <Button data-review onClick={() => void review(true)} disabled={reviewBusy || waiting}>
        <CheckIcon /> Mark as reviewed
      </Button>
    ) : reviewedHere === item.id ? (
      <Button variant="quiet" data-review-undo onClick={() => void review(false)} disabled={reviewBusy || waiting}>
        Undo review
      </Button>
    ) : null;
  const when = [day ? dayTag(trip, day) : null, day ? fmtDay(day) : null, eventTimeText(item, trip.timeZone)]
    .filter(Boolean)
    .join(" · ");

  const menuAction = (fn: (fresh: PlanItemDTO) => void) => () => {
    setMenuOpen(false);
    void leave((fresh) => fn(fresh ?? item));
  };

  return (
    <PanelEdits.Provider value={edits}>
      <SidePanel
        open={open}
        onClose={requestClose}
        onExited={props.onExited}
        presentation={presentation}
        className={props.className}
        size="wide"
        labelledBy={titleId}
        closeLabel={presentation === "page" ? "Back to trip" : "Close event"}
        closeText="← Trip"
        closeDisabled={waiting}
        triggerSelector={props.triggerSelector ?? `[data-details="${item.id}"]`}
        initialFocus={
          props.focusTitle && canEdit ? () => ref.current?.querySelector<HTMLElement>("#ev-title") ?? null : undefined
        }
        panelRef={ref}
        bar={
          <div className={styles.step}>
            {(
              [
                ["prev", props.prev, "Previous", "Previous event"],
                ["next", props.next, "Next", "Next event"],
              ] as const
            ).map(([step, target, text, labelPrefix]) => (
              <Button
                key={step}
                variant="quiet"
                data-step={step}
                disabled={!target || waiting}
                onClick={() => target && go(target)}
                aria-label={target ? `${labelPrefix}: ${target.title}` : `No ${labelPrefix.toLowerCase()}`}
              >
                {step === "prev" ? <BackIcon /> : null}
                <span className={styles.stepText}>{text}</span>
                {step === "next" ? <ForwardIcon /> : null}
              </Button>
            ))}
          </div>
        }
        actions={
          <>
            {canEdit && props.onAskAi ? (
              <AskAiButton
                data-event-ask-ai
                disabled={waiting}
                aria-label={`Ask AI about ${item.title}`}
                onClick={() => props.onAskAi!(item)}
              />
            ) : null}
            {reviewControl ? <span className={styles.reviewInBar}>{reviewControl}</span> : null}
            {canShowCard(item) || (canEdit && (props.onDuplicate || props.onDelete || props.onOutcome)) ? (
              <Menu
                open={menuOpen}
                onOpenChange={setMenuOpen}
                className={styles.moreMenu}
                popupClassName={styles.menuPopup}
                trigger={(p) => (
                  <button
                    type="button"
                    className={styles.more}
                    data-event-menu
                    aria-label={`More actions for ${item.title}`}
                    {...p}
                  >
                    <DotsIcon />
                  </button>
                )}
              >
                {pickingDay ? (
                  <DayItems
                    item={item}
                    tripDates={dateRange(trip.startDate, trip.endDate)}
                    onBack={() => setPickingDay(false)}
                    onMove={(date) => {
                      setPickingDay(false);
                      menuAction((fresh) => props.onMoveToDay!(fresh, date))();
                    }}
                  />
                ) : (
                  <>
                    {canShowCard(item) ? (
                      <MenuItem
                        icon={<ShowIcon />}
                        data-show-to-driver
                        onClick={() => {
                          setMenuOpen(false);
                          setShowing(true);
                        }}
                      >
                        Show to a driver
                      </MenuItem>
                    ) : null}
                    {canEdit && props.onOutcome ? (
                      <OutcomeItems
                        item={item}
                        canMove={Boolean(props.onMoveToDay) && !item.flightDetails}
                        onOutcome={(outcome) => menuAction((fresh) => props.onOutcome!(fresh, outcome))()}
                        onPickDay={() => setPickingDay(true)}
                      />
                    ) : null}
                    {canEdit && props.onDuplicate ? (
                      <MenuItem icon={<CopyIcon />} disabled={locked} onClick={menuAction(props.onDuplicate)}>
                        Duplicate
                        {online ? null : <NeedsConnection />}
                      </MenuItem>
                    ) : null}
                    {canEdit && props.onDelete ? (
                      <MenuItem icon={<TrashIcon />} danger disabled={locked} onClick={menuAction(props.onDelete)}>
                        Delete event
                        {online ? null : <NeedsConnection />}
                      </MenuItem>
                    ) : null}
                  </>
                )}
              </Menu>
            ) : null}
          </>
        }
        notices={notices}
      >
        {showing ? (
          <ShowCard item={item} triggerSelector="[data-event-menu]" onClose={() => setShowing(false)} />
        ) : null}
        <header key={`head-${item.id}`} className={styles.head}>
          <p className={styles.when}>
            {props.num ? <StopNumber n={props.num} /> : null}
            <span>{when}</span>
          </p>
          <EventTitle
            tripId={trip.id}
            item={item}
            canEdit={canEdit}
            headingId={titleId}
            as={presentation === "page" ? "h1" : "h2"}
            startOpen={props.focusTitle}
            onSaved={onSaved}
          />
          <div className={styles.tags}>
            {item.bookingStatus === "needs_booking" ? <Tag tone="need">Needs booking</Tag> : null}
            {item.bookingStatus === "booked" ? <Tag tone="booked">Booked</Tag> : null}
            {draft ? <Tag tone="soft">AI draft, unverified</Tag> : null}
          </div>
          {reviewControl ? <p className={styles.reviewInHead}>{reviewControl}</p> : null}
          <span role="status" className="visually-hidden">
            {!draft && reviewedHere === item.id
              ? "Marked as reviewed. The price stays an estimate until you confirm it."
              : ""}
          </span>
        </header>

        <EventMap
          item={item}
          destination={trip.destination}
          mapsKey={props.mapsKey}
          vectorTileUrl={props.vectorTileUrl}
          vectorGlyphsUrl={props.vectorGlyphsUrl}
        />

        <div key={`sections-${item.id}`} className={styles.sections}>
          <section className={styles.section} aria-label="Details">
            <EventProperties
              tripId={trip.id}
              today={trip.today}
              item={item}
              canEdit={canEdit}
              defaultCurrency={props.defaultCurrency}
              recentCurrencies={props.recentCurrencies}
              members={props.members}
              currentUserId={props.currentUserId}
              onSaved={onSaved}
              onTypeAcross={(type) => {
                setTypeError(null);
                setTypeAcross(type);
              }}
            />
          </section>

          {item.flightDetails ? (
            <FlightSection trip={trip} item={item} canEdit={canEdit} onSaved={onSaved} />
          ) : (
            <WhenSection trip={trip} item={item} canEdit={canEdit} onSaved={onSaved} />
          )}

          <PlaceSection
            trip={trip}
            item={item}
            canEdit={canEdit}
            placeLookup={props.placeLookup ?? false}
            fallbackCenter={props.fallbackCenter}
            vectorTileUrl={props.vectorTileUrl}
            vectorGlyphsUrl={props.vectorGlyphsUrl}
            openingHours={props.openingHours}
            onSaved={onSaved}
          />

          {item.links.length ? (
            <section className={styles.section} aria-labelledby={`${titleId}-links`}>
              <h3 className={styles.label} id={`${titleId}-links`}>
                Links
              </h3>
              <div className={styles.links}>
                {item.links.map((l, i) => (
                  <ButtonLink key={i} variant="quiet" external href={l.url}>
                    {l.label} · {providerLabel(l.url)} ↗
                  </ButtonLink>
                ))}
              </div>
            </section>
          ) : null}

          {canEdit ? (
            <NotesEditor
              ref={notesRef}
              tripId={trip.id}
              item={item}
              onSaved={(saved) => {
                remember(saved);
                props.onNotesSaved(saved);
              }}
            />
          ) : (
            <section className={styles.section} aria-labelledby={`${titleId}-notes`}>
              <h3 className={styles.label} id={`${titleId}-notes`}>
                Notes
              </h3>
              {item.notes ? <p className={styles.notes}>{item.notes}</p> : <p className="note">No notes.</p>}
            </section>
          )}

          {typeAcross ? (
            <Modal
              title={
                typeAcross === "flight"
                  ? "Make this a flight?"
                  : `Make this ${TYPE_LABEL[typeAcross].toLowerCase()} instead of a flight?`
              }
              onClose={() => setTypeAcross(null)}
              fallbackFocus={() => ref.current?.querySelector<HTMLElement>('[data-inline-edit="Type"]') ?? null}
              subtitle={
                typeAcross === "flight"
                  ? `A flight keeps its airports and local times instead of a date and time, so this event's date, time, zone and duration are cleared. Add the flight's details afterwards.${item.bookingStatus === "booked" ? " It's marked booked, and a flight counts as booked only once both airports and times are in, so it will need booking again until you add them." : ""}`
                  : "This clears the flight's airline, number, airports and times. Add the date and time afterwards."
              }
            >
              {(close) => (
                <>
                  {typeError ? <FormError>{typeError}</FormError> : null}
                  <ModalActions>
                    <Button variant="quiet" onClick={close} disabled={typeBusy}>
                      Keep the type
                    </Button>
                    <Button variant="dangerFill" onClick={() => void changeTypeAcross()} disabled={typeBusy}>
                      {typeBusy ? "Changing…" : "Change type and clear times"}
                    </Button>
                  </ModalActions>
                </>
              )}
            </Modal>
          ) : null}
        </div>
      </SidePanel>
    </PanelEdits.Provider>
  );
}
