import { describe, expect, it } from "vitest";
import { modelListHeight } from "../../src/renderer/planning/modelCatalog";

describe("Fitting the writer menu to its results", () => {
  it("fits a favourite or filtered match without a blank list below it", () => {
    expect(modelListHeight(1, 28, 145, 370, 306)).toBe(173);
    expect(modelListHeight(2, 28, 145, 370, 306)).toBe(201);
  });

  it("leaves the repository visible when five results fit, and uses more room when necessary", () => {
    expect(modelListHeight(12, 28, 145, 370, 306)).toBe(285);
    expect(modelListHeight(12, 28, 145, 370, 148)).toBe(369);
  });

  it("rounds fractional rows as a group without exceeding a short viewport", () => {
    expect(modelListHeight(3, 32.5, 145, 410, 350)).toBe(243);
    expect(modelListHeight(12, 32.5, 145, 410, 350)).toBe(340);
    expect(modelListHeight(12, 32.5, 145, 170, 128)).toBe(170);
  });
});
