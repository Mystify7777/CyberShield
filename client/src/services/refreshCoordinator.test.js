import test from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import { refreshSession } from "./refreshCoordinator.js";

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

test("startup restoration and 401 recovery share one refresh-cookie rotation", async () => {
  const originalPost = axios.post;
  const gate = deferred();
  let refreshCalls = 0;

  axios.post = async (url, body, config) => {
    assert.equal(url, "/auth/refresh");
    assert.equal(body, null);
    assert.equal(config?._skipAuthRefresh, true);
    refreshCalls += 1;
    return gate.promise;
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
    axios.post = originalPost;
  }
});

test("refresh coordinator clears a rejected in-flight operation for a later retry", async () => {
  const originalPost = axios.post;
  let refreshCalls = 0;

  axios.post = async () => {
    refreshCalls += 1;
    throw new Error("refresh unavailable");
  };

  try {
    await assert.rejects(refreshSession(), /refresh unavailable/);
    await assert.rejects(refreshSession(), /refresh unavailable/);
    assert.equal(refreshCalls, 2);
  } finally {
    axios.post = originalPost;
  }
});
