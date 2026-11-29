import test from "node:test";
import assert from "node:assert/strict";
import { refreshSession } from "./refreshCoordinator.js";

const deferred = () => {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

test("startup restoration and 401 recovery share one refresh-cookie rotation", async () => {
  const originalFetch = globalThis.fetch;
  const gate = deferred();
  let refreshCalls = 0;

  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/auth/refresh");
    assert.equal(options.method, "POST");
    refreshCalls += 1;

    const response = await gate.promise;
    return {
      ok: true,
      status: 200,
      json: async () => response
    };
  };

  try {
    // These represent AuthContext startup and the API interceptor independently.
    const startupRestoration = refreshSession();
    const unauthorizedRecovery = refreshSession();

    assert.strictEqual(unauthorizedRecovery, startupRestoration);
    assert.equal(refreshCalls, 1);

    gate.resolve({
      data: {
        accessToken: "rotated-access-token",
        user: { _id: "user_1" }
      }
    });

    const [startupSession, recoveredSession] = await Promise.all([
      startupRestoration,
      unauthorizedRecovery
    ]);

    assert.strictEqual(recoveredSession, startupSession);
    assert.equal(startupSession.accessToken, "rotated-access-token");
    assert.equal(refreshCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("refresh coordinator clears a rejected in-flight operation for a later retry", async () => {
  const originalFetch = globalThis.fetch;
  let refreshCalls = 0;

  globalThis.fetch = async () => {
    refreshCalls += 1;
    return {
      ok: false,
      status: 401,
      json: async () => ({ message: "refresh unavailable" })
    };
  };

  try {
    await assert.rejects(refreshSession(), /401|refresh unavailable/i);
    await assert.rejects(refreshSession(), /401|refresh unavailable/i);
    assert.equal(refreshCalls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
