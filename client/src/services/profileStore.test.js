import test from "node:test";
import assert from "node:assert/strict";
import {
  clearCachedProfile,
  persistCachedProfile,
  readCachedProfile,
  subscribeToProfile,
  updateCachedProfile,
  writeCachedProfile
} from "./profileStore.js";

const createStorage = () => {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear()
  };
};

test("profile store strips credentials and publishes updates", () => {
  const previousLocalStorage = globalThis.localStorage;
  const previousWindow = globalThis.window;
  globalThis.localStorage = createStorage();
  globalThis.window = {};

  const updates = [];
  const unsubscribe = subscribeToProfile((profile) => updates.push(profile));

  try {
    writeCachedProfile({
      _id: "user_1",
      role: "USER",
      token: "legacy-access-token",
      accessToken: "access-token"
    });

    const stored = JSON.parse(globalThis.localStorage.getItem("user"));
    assert.deepEqual(stored, { _id: "user_1", role: "USER" });
    assert.equal(readCachedProfile().token, undefined);
    assert.equal(readCachedProfile().accessToken, undefined);

    updateCachedProfile({ coins: 80 });
    assert.equal(readCachedProfile().coins, 80);
    assert.equal(updates.length, 2);
    assert.equal(updates[1].coins, 80);
  } finally {
    unsubscribe();
    clearCachedProfile();
    globalThis.localStorage = previousLocalStorage;
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("persistCachedProfile does not notify subscribers", () => {
  const previousLocalStorage = globalThis.localStorage;
  globalThis.localStorage = createStorage();

  const updates = [];
  const unsubscribe = subscribeToProfile((profile) => updates.push(profile));

  try {
    const persisted = persistCachedProfile({
      _id: "user_1",
      name: "Updated",
      accessToken: "must-not-persist"
    });

    assert.deepEqual(persisted, { _id: "user_1", name: "Updated" });
    assert.deepEqual(readCachedProfile(), persisted);
    assert.equal(updates.length, 0);
  } finally {
    unsubscribe();
    clearCachedProfile();
    globalThis.localStorage = previousLocalStorage;
  }
});
