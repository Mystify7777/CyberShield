import { describe, expect, it } from "vitest";
import TrustScanReport from "../../src/models/TrustScanReport.js";

describe("TrustScanReport indexes", () => {
  it("enforces one persisted report per job", () => {
    const jobIndexes = TrustScanReport.schema
      .indexes()
      .filter(([fields]) => fields.jobId === 1);

    expect(jobIndexes).toContainEqual([
      { jobId: 1 },
      { unique: true }
    ]);
  });
});
