import { describe, expect, it } from "vitest";
import { dismissToast, EMPTY_TOAST_STATE, enqueueToast } from "@/components/ui/Toast/toast-queue";

const UNDO = { message: "Event deleted.", actionLabel: "Undo", onAction: () => {} };
const THEME_ERR = {
  message: "Theme changed for this visit, but it couldn't be saved to your account.",
  actionLabel: "Try again",
  onAction: () => {},
  quiet: true,
};
const LIVE_NOTE = { message: "Updated from another device.", quiet: true };

describe("toast queue (quiet action vs Undo)", () => {
  it("queues a theme save-failure note behind an active Undo toast and shows it once Undo closes", () => {
    const s1 = enqueueToast(EMPTY_TOAST_STATE, UNDO, 1);
    expect(s1.current?.message).toBe(UNDO.message);
    expect(s1.pendingQuiet).toBeNull();

    const s2 = enqueueToast(s1, THEME_ERR, 2);
    expect(s2.current?.message).toBe(UNDO.message);
    expect(s2.pendingQuiet?.message).toBe(THEME_ERR.message);

    const s3 = dismissToast(s2);
    expect(s3.current?.message).toBe(THEME_ERR.message);
    expect(s3.current?.quiet).toBe(true);
    expect(s3.pendingQuiet).toBeNull();

    const s4 = dismissToast(s3);
    expect(s4).toEqual(EMPTY_TOAST_STATE);
  });

  it("never drops a later Undo toast when a theme save-failure note is showing, and restores the note after", () => {
    const s1 = enqueueToast(EMPTY_TOAST_STATE, THEME_ERR, 1);
    expect(s1.current?.message).toBe(THEME_ERR.message);

    const s2 = enqueueToast(s1, UNDO, 2);
    expect(s2.current?.message).toBe(UNDO.message);
    expect(s2.pendingQuiet?.message).toBe(THEME_ERR.message);

    const s3 = dismissToast(s2);
    expect(s3.current?.message).toBe(THEME_ERR.message);
    expect(s3.pendingQuiet).toBeNull();
  });

  it("preserves a queued quiet action toast when Undo's confirmation toast appears after dismissal", () => {
    const s1 = enqueueToast(EMPTY_TOAST_STATE, UNDO, 1);
    const s2 = enqueueToast(s1, THEME_ERR, 2);
    // Undo clicked -> promotes THEME_ERR, then Undo's confirmation ("Event restored.") arrives
    const s3 = dismissToast(s2);
    const s4 = enqueueToast(s3, { message: "Event restored." }, 3);
    expect(s4.current?.message).toBe("Event restored.");
    expect(s4.pendingQuiet?.message).toBe(THEME_ERR.message);

    const s5 = dismissToast(s4);
    expect(s5.current?.message).toBe(THEME_ERR.message);
    expect(s5.pendingQuiet).toBeNull();
  });

  it("still drops a plain passing quiet note while Undo is showing", () => {
    const s1 = enqueueToast(EMPTY_TOAST_STATE, UNDO, 1);
    const s2 = enqueueToast(s1, LIVE_NOTE, 2);
    expect(s2.current?.message).toBe(UNDO.message);
    expect(s2.pendingQuiet).toBeNull();
  });

  it("never drops a showing theme save-failure note when a plain quiet note arrives, and restores it after", () => {
    const s1 = enqueueToast(EMPTY_TOAST_STATE, THEME_ERR, 1);
    const s2 = enqueueToast(s1, LIVE_NOTE, 2);
    expect(s2.current?.message).toBe(LIVE_NOTE.message);
    expect(s2.pendingQuiet?.message).toBe(THEME_ERR.message);
    expect(s2.pendingQuiet?.actionLabel).toBe("Try again");

    const s3 = dismissToast(s2);
    expect(s3.current?.message).toBe(THEME_ERR.message);
    expect(s3.current?.actionLabel).toBe("Try again");
    expect(s3.pendingQuiet).toBeNull();
  });

  it("preserves a showing theme save-failure note across both a plain note and a following quiet note", () => {
    const s1 = enqueueToast(EMPTY_TOAST_STATE, THEME_ERR, 1);
    const s2 = enqueueToast(s1, { message: "Event added." }, 2);
    expect(s2.current?.message).toBe("Event added.");
    expect(s2.pendingQuiet?.message).toBe(THEME_ERR.message);

    const s3 = enqueueToast(s2, LIVE_NOTE, 3);
    expect(s3.current?.message).toBe(LIVE_NOTE.message);
    expect(s3.pendingQuiet?.message).toBe(THEME_ERR.message);

    const s4 = dismissToast(s3);
    expect(s4.current?.message).toBe(THEME_ERR.message);
    expect(s4.pendingQuiet).toBeNull();
  });

  it("replaces an older theme save-failure note with a newer one instead of queueing a duplicate", () => {
    const s1 = enqueueToast(EMPTY_TOAST_STATE, THEME_ERR, 1);
    const s2 = enqueueToast(s1, { ...THEME_ERR, message: "Still couldn't save theme." }, 2);
    expect(s2.current?.message).toBe("Still couldn't save theme.");
    expect(s2.pendingQuiet).toBeNull();
  });

  it("preserves after-header and after-theme placement across queueing and promotion", () => {
    const afterHeader = { ...THEME_ERR, placement: "after-header" as const };
    const s1 = enqueueToast(EMPTY_TOAST_STATE, UNDO, 1);
    const s2 = enqueueToast(s1, afterHeader, 2);
    const s3 = dismissToast(s2);
    expect(s3.current?.placement).toBe("after-header");

    const afterTheme = { ...THEME_ERR, placement: "after-theme" as const };
    const t1 = enqueueToast(EMPTY_TOAST_STATE, UNDO, 3);
    const t2 = enqueueToast(t1, afterTheme, 4);
    const t3 = dismissToast(t2);
    expect(t3.current?.placement).toBe("after-theme");
  });
});
