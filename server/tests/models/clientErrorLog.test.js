import { describe, expect, it } from "vitest";
import ClientErrorLog from "../../src/models/ClientErrorLog.js";

describe("ClientErrorLog security schema", () => {
  it("bounds diagnostic fields and defines a 30-day TTL index", () => {
    const schema = ClientErrorLog.schema;

    expect(schema.path("message").options.maxlength).toBe(2000);
    expect(schema.path("stack").options.maxlength).toBe(10000);
    expect(schema.path("componentStack").options.maxlength).toBe(10000);
    expect(schema.path("path").options.maxlength).toBe(512);
    expect(schema.path("userAgent").options.maxlength).toBe(512);
    expect(schema.path("identityType").enumValues).toEqual([
      "authenticated",
      "anonymous"
    ]);

    const ttlIndex = schema.indexes().find(([fields, options]) =>
      fields.createdAt === 1 && options.expireAfterSeconds === 30 * 24 * 60 * 60
    );

    expect(ttlIndex).toBeDefined();
  });
});
