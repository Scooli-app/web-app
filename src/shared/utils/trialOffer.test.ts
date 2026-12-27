import { describe, expect, it } from "vitest";
import { discountedCents, trialOfferPercent } from "./trialOffer";

const OFFER = { monthlyPercent: 50, annualPercent: null, expiresAt: "2027-01-03T10:00:00Z" };

describe("trialOffer", () => {
  it("applies only to the regular Pro plans that have a discount", () => {
    expect(trialOfferPercent(OFFER, "pro_monthly")).toBe(50);
    expect(trialOfferPercent(OFFER, "pro_annual")).toBeNull();
    expect(trialOfferPercent(OFFER, "pro_monthly_promo_rega2026")).toBeNull();
    expect(trialOfferPercent(null, "pro_monthly")).toBeNull();
  });

  it("never shows less than what is charged", () => {
    expect(discountedCents(699, 50)).toBe(350);
    expect(discountedCents(6710, 20)).toBe(5368);
  });
});
