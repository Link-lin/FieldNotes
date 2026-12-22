import { describe, expect, it } from "vitest";
import { stayName } from "@/shared/stay";

describe("stayName", () => {
  it.each([
    "Check in: Outrigger Reef",
    "Check-in Outrigger Reef",
    "check in to Outrigger Reef",
    "Check-In : Outrigger Reef",
  ])("drops the check-in from %s", (title) => expect(stayName(title)).toBe("Outrigger Reef"));

  it("keeps a name that only starts alike, or is nothing but the check-in", () => {
    expect(stayName("Checkinn Lodge")).toBe("Checkinn Lodge");
    expect(stayName("Check in")).toBe("Check in");
    expect(stayName("Tokyo Inn")).toBe("Tokyo Inn");
  });
});
