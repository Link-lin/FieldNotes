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

  it("still drops a plain passing quiet note while Undo is showing", () => {
    const s1 = enqueueToast(EMPTY_TOAST_STATE, UNDO, 1);
    const s2 = enqueueToast(s1, LIVE_NOTE, 2);
    expect(s2.current?.message).toBe(UNDO.message);
    expect(s2.pendingQuiet).toBeNull();
  });
});
