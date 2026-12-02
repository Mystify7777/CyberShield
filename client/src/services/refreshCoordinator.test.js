import test from "node:test";
import assert from "node:assert/strict";
import {
  closeRefreshChannel,
  refreshClient,
  refreshSession,
  subscribeToRemoteSession
} from "./refreshCoordinator.js";

const deferred = () => {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

test("startup restoration and 401 recovery share one refresh-cookie rotation", async () => {
  const originalPost = refreshClient.post;
  const gate = deferred();
  let refreshCalls = 0;

  refreshClient.post = async (url, body) => {
    assert.equal(url, "/auth/refresh");
    assert.equal(body, null);
    refreshCalls += 1;
    return gate.promise;
  };

  try {
    const startupRestoration = refreshSession();
    const unauthorizedRecovery = refreshSession();

    assert.strictEqual(unauthorizedRecovery, startupRestoration);
    assert.equal(refreshCalls, 1);

    gate.resolve({
      data: {
        success: true,
        data: {
          accessToken: "rotated-access-token",
          user: { _id: "user_1" }
        }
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
    refreshClient.post = originalPost;
  }
});

test("refresh coordinator uses the browser-wide Web Lock when available", async () => {
  const originalPost = refreshClient.post;
  const originalNavigator = globalThis.navigator;
  let lockCalls = 0;

  globalThis.navigator = {
    locks: {
      request: async (name, options, callback) => {
        lockCalls += 1;
        assert.equal(name, "cybershield-auth-refresh");
        assert.deepEqual(options, { mode: "exclusive" });
        return callback();
      }
    }
  };

  refreshClient.post = async () => ({
    data: {
      success: true,
      data: {
        accessToken: "locked-refresh-token",
        user: { _id: "user_1" }
      }
    }
  });

  try {
    const session = await refreshSession();
    assert.equal(session.accessToken, "locked-refresh-token");
    assert.equal(lockCalls, 1);
  } finally {
    refreshClient.post = originalPost;
    if (originalNavigator === undefined) delete globalThis.navigator;
    else globalThis.navigator = originalNavigator;
  }
});

test("refresh coordinator clears a rejected in-flight operation for a later retry", async () => {
  const originalPost = refreshClient.post;
  let refreshCalls = 0;

  refreshClient.post = async () => {
    refreshCalls += 1;
    throw new Error("refresh unavailable");
  };

  try {
    await assert.rejects(refreshSession(), /refresh unavailable/);
    await assert.rejects(refreshSession(), /refresh unavailable/);
    assert.equal(refreshCalls, 2);
  } finally {
    refreshClient.post = originalPost;
  }
});


test("BroadcastChannel stays closed until a refresh needs cross-tab messaging", () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel;
  const instances = [];

  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.listeners = new Map();
      this.closed = false;
      this.posted = [];
      instances.push(this);
    }

    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }

    postMessage(message) {
      this.posted.push(message);
    }

    close() {
      this.closed = true;
    }
  }

  globalThis.BroadcastChannel = FakeBroadcastChannel;

  try {
    closeRefreshChannel();
    assert.equal(instances.length, 0);

    const session = { accessToken: "broadcast-token", user: { _id: "user_1" } };
    const originalPost = refreshClient.post;
    refreshClient.post = async () => ({ data: { data: session } });

    return refreshSession().then((result) => {
      assert.strictEqual(result, session);
      assert.equal(instances.length, 1);
      assert.equal(instances[0].name, "cybershield-auth");
      assert.deepEqual(instances[0].posted, [{
        type: "session-refreshed",
        session
      }]);

      closeRefreshChannel();
      assert.equal(instances[0].closed, true);

      refreshClient.post = originalPost;
      closeRefreshChannel();
      if (originalBroadcastChannel === undefined) delete globalThis.BroadcastChannel;
      else globalThis.BroadcastChannel = originalBroadcastChannel;
    }).catch((error) => {
      refreshClient.post = originalPost;
      closeRefreshChannel();
      if (originalBroadcastChannel === undefined) delete globalThis.BroadcastChannel;
      else globalThis.BroadcastChannel = originalBroadcastChannel;
      throw error;
    });
  } catch (error) {
    closeRefreshChannel();
    if (originalBroadcastChannel === undefined) delete globalThis.BroadcastChannel;
    else globalThis.BroadcastChannel = originalBroadcastChannel;
    throw error;
  }
});

test("closing the BroadcastChannel allows a clean channel to be created again", async () => {
  const originalBroadcastChannel = globalThis.BroadcastChannel;
  const instances = [];

  class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.listeners = new Map();
      this.closed = false;
      this.posted = [];
      instances.push(this);
    }

    addEventListener(type, listener) {
      this.listeners.set(type, listener);
    }

    postMessage(message) {
      this.posted.push(message);
    }

    close() {
      this.closed = true;
    }
  }

  globalThis.BroadcastChannel = FakeBroadcastChannel;
  const originalPost = refreshClient.post;
  refreshClient.post = async () => ({
    data: {
      data: { accessToken: "cycle-token", user: { _id: "user_1" } }
    }
  });

  try {
    await refreshSession();
    closeRefreshChannel();
    await refreshSession();

    assert.equal(instances.length, 2);
    assert.equal(instances[0].closed, true);
    assert.equal(instances[1].closed, false);
    assert.notStrictEqual(instances[0], instances[1]);
  } finally {
    refreshClient.post = originalPost;
    closeRefreshChannel();
    if (originalBroadcastChannel === undefined) delete globalThis.BroadcastChannel;
    else globalThis.BroadcastChannel = originalBroadcastChannel;
  }
});
