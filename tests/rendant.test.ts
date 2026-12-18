import { describe, expect, it } from "vitest";
import { authorizedRevenueRequest } from "~/server/domain/rendant";

describe("SVU revenue access", () => {
  it("requires the dedicated secret on the exact club host", () => {
    const key = "x".repeat(48);
    const auth = "Bearer " + key;
    expect(authorizedRevenueRequest("svu.kontor2.com", auth, key)).toBe(true);
    expect(authorizedRevenueRequest("other.kontor2.com", auth, key)).toBe(false);
    expect(authorizedRevenueRequest("svu.kontor2.com", auth, undefined)).toBe(false);
    expect(authorizedRevenueRequest("svu.kontor2.com", null, key)).toBe(false);
    expect(authorizedRevenueRequest("svu.kontor2.com", auth, "y".repeat(48))).toBe(false);
  });
});
