import test from "node:test";
import assert from "node:assert/strict";
import {
  clearAccessToken,
  getAccessToken,
  invalidateSession,
  setAccessToken,
  subscribeToSessionInvalidation
} from "./authToken.js";

test("access token stays in memory and is cleared on session invalidation", () => {
  const invalidations = [];
  const unsubscribe = subscribeToSessionInvalidation((reason) => invalidations.push(reason));

  try {
    setAccessToken("access-jwt");
    assert.equal(getAccessToken(), "access-jwt");

    invalidateSession("refresh-failed");
    assert.equal(getAccessToken(), null);
    assert.deepEqual(invalidations, ["refresh-failed"]);
  } finally {
    unsubscribe();
    clearAccessToken();
  }
});
