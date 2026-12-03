import { describe, expect, it } from "vitest";
import TrustScanJob from "../../src/models/TrustScanJob.js";

describe("TrustScanJob indexes", () => {
  it("allows only one queued or running job per user and domain", () => {
    const activeIndex = TrustScanJob.schema
      .indexes()
      .find(([fields]) =>
        fields.userId === 1 && fields.normalizedDomain === 1
      );

    expect(activeIndex).toEqual([
      { userId: 1, normalizedDomain: 1 },
      {
        unique: true,
        partialFilterExpression: {
          status: { $in: ["queued", "running"] }
        }
      }
    ]);
  });
});
