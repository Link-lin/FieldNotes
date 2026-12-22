import { describe, expect, it, vi } from "vitest";
import { createSavedNavigation } from "@/lib/offline/saved-navigation";
import { NOT_SAVED } from "@/server/modules/offline/offline.service";

vi.mock("server-only", () => ({}));

const TRIP = "/trips/11111111-1111-4111-8111-111111111111";
const EVENT = "22222222-2222-4222-8222-222222222222";

function setup({ online = true, saved = [TRIP, "/"] } = {}) {
  const timers: Array<() => void> = [];
  const load = vi.fn();
  let placeholder = false;
  const navigation = createSavedNavigation({
    isOnline: () => online,
    origin: () => "https://app.test",
    isSaved: async (path) => saved.includes(path),
    loading: () => placeholder,
    load,
    setTimeout: (fn) => timers.push(fn),
    clearTimeout: (id) => void (typeof id === "number" && (timers[id - 1] = () => {})),
  });
  navigation.shown("/");
  const wait = async () => {
    for (const fn of timers) fn();
    await new Promise((r) => setImmediate(r));
  };
  return { navigation, load, wait, placeholder: (v: boolean) => (placeholder = v) };
}

describe("going to a saved page (TRIP-13)", () => {
  it("loads it at once without a network", async () => {
    const t = setup({ online: false });
    await t.navigation.start(TRIP, "push");
    expect(t.load).toHaveBeenCalledWith(`https://app.test${TRIP}`, false);
  });

  it("loads it after 3 s when the new page has not come, a placeholder not counting", async () => {
    const t = setup();
    t.placeholder(true);
    await t.navigation.start(TRIP, "push");
    t.navigation.shown(TRIP);
    expect(t.load).not.toHaveBeenCalled();
    await t.wait();
    expect(t.load).toHaveBeenCalledTimes(1);
  });

  it("leaves a page that arrived, one that is not saved, and the page on screen", async () => {
    const t = setup();
    await t.navigation.start(TRIP, "push");
    t.navigation.shown(TRIP);
    await t.wait();
    await t.navigation.start("/settings", "push");
    await t.wait();
    await t.navigation.start(`${TRIP}?view=ideas`, "replace");
    await t.wait();
    expect(t.load).not.toHaveBeenCalled();
  });

  it("opens an event's page in its saved trip", async () => {
    const t = setup({ online: false });
    await t.navigation.start(`${TRIP}/items/${EVENT}`, "push");
    expect(t.load).toHaveBeenCalledWith(`https://app.test${TRIP}?event=${EVENT}`, false);
  });

  it("saves the map's worker and not the builds the bundler copies beside it", () => {
    const file = (name: string) => `${name}.0lwbbpbzrhyj2.mjs`;
    expect(NOT_SAVED.test(file("maplibre-gl-worker"))).toBe(false);
    for (const name of ["maplibre-gl", "maplibre-gl-dev", "maplibre-gl-worker-dev", "maplibre-gl-shared"])
      expect(NOT_SAVED.test(file(name))).toBe(true);
  });
});
