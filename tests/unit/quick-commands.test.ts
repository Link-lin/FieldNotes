import { describe, expect, it } from "vitest";
import type { PlanItemDTO } from "@/shared/dto";
import { parseQuickCommand } from "@/shared/quick-commands";

const event = (title: string, location: string | null = null) => ({ id: title, title, location }) as PlanItemDTO;
const museum = event("Kauaʻi Museum", "Līhuʻe");
const beach = event("Hāʻena Beach");
const dinner = event("Dinner at Hanalei Dolphin");
const second = event("Dinner at Bar Acuda");
const day = { current: beach, open: [beach, museum, dinner] };
const say = (text: string, with_ = day) => parseQuickCommand(text, with_);
const marked = (text: string, with_ = day) => {
  const said = say(text, with_);
  return said?.kind === "mark" ? [said.outcome, ...said.matches.map((i) => i.title)] : said;
};

describe("sentences understood on the device (TRIP-17)", () => {
  it.each([
    ["running 30 min late", 30],
    ["we're an hour behind", 60],
    ["30 minutes late", 30],
    ["We’re running half an hour late.", 30],
    ["i'm running 1 hr behind", 60],
    ["we are running late by 45 minutes", 45],
    ["2 hours behind", 120],
    ["running late", null],
    ["we'll be 20 min late", 20],
    ["I'm going to be 20 min late", 20],
    ["half hour late", 30],
    ["1.5 hours late", 90],
  ])("reads %j as running late", (text, minutes) => {
    expect(say(text)).toEqual({ kind: "late", minutes });
  });

  it("skips or finishes the event named, whatever the accents, case or 'the'", () => {
    expect(marked("Skip the museum")).toEqual(["skipped", "Kauaʻi Museum"]);
    expect(marked("skip dinner")).toEqual(["skipped", "Dinner at Hanalei Dolphin"]);
    expect(marked("done with the Haena beach")).toEqual(["done", "Hāʻena Beach"]);
    expect(marked("we finished dinner!")).toEqual(["done", "Dinner at Hanalei Dolphin"]);
    expect(marked("skip lihue")).toEqual(["skipped", "Kauaʻi Museum"]);
  });

  it("takes 'done' alone to mean what is on now", () => {
    expect(marked("done")).toEqual(["done", "Hāʻena Beach"]);
    expect(say("done", { current: null as never, open: [dinner] })).toBeNull();
  });

  it("gives every match when several fit, to ask which", () => {
    expect(marked("skip dinner", { current: beach, open: [dinner, second] })).toEqual([
      "skipped",
      "Dinner at Hanalei Dolphin",
      "Dinner at Bar Acuda",
    ]);
  });

  it.each(["I'm done", "all done", "we're done"])("takes %j to mean what is on now", (text) => {
    expect(marked(text)).toEqual(["done", "Hāʻena Beach"]);
  });

  it.each(["next", "what's next", "What is next?", "where are we going next", "where next"])("answers %j", (text) => {
    expect(say(text)).toEqual({ kind: "next" });
  });

  it.each(["where are we staying", "Where are we sleeping tonight?", "hotel", "where's our hotel"])(
    "answers %j",
    (text) => {
      expect(say(text)).toEqual({ kind: "stay" });
    },
  );

  it.each([
    "Skip the museum and find us lunch",
    "should we skip the museum?",
    "skip the museum?",
    "skip the aquarium",
    "are we running late?",
    "find a hotel",
    "is dinner done",
    "13 hours late",
    "we'll be 2000 minutes late",
    "skip the",
    "",
  ])("leaves %j to the AI or a search", (text) => {
    expect(say(text)).toBeNull();
  });
});

describe("questions about the weather (TRIP-20)", () => {
  it.each([
    "Will it rain?",
    "what's the weather",
    "weather",
    "is it going to rain later",
    "How is the weather like today?",
  ])("answers %j", (text) => expect(say(text)).toEqual({ kind: "weather", tomorrow: false }));

  it("knows tomorrow from today", () => {
    expect(say("will it rain tomorrow?")).toEqual({ kind: "weather", tomorrow: true });
  });

  it.each(["It's raining, swap something", "what should we do if it rains", "weather is nice, book a boat"])(
    "leaves %j for the AI",
    (text) => expect(say(text)).toBeNull(),
  );
});
