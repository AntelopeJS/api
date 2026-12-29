import assert from "node:assert";

import { continueWith, pendingOf } from "../thenable";
import { nullPrototypeThenable } from "./thenable";

describe("Thenable assimilation", () => {
  it("keeps plain values synchronous", () => {
    const plainValues: unknown[] = [
      undefined,
      null,
      0,
      "ok",
      {},
      { then: 42 },
      () => "fn",
    ];

    for (const value of plainValues) {
      assert.equal(pendingOf(value), undefined);
      let ran = false;
      const result = continueWith(value, (resolved) => {
        ran = true;
        return resolved;
      });
      assert.equal(ran, true);
      assert.equal(result, value);
    }
  });

  it("returns native promises as is and chains continueWith", async () => {
    const promise = Promise.resolve("native");

    assert.equal(pendingOf(promise), promise);
    assert.equal(
      await continueWith(promise, (value) => `${value}:next`),
      "native:next",
    );
  });

  it("assimilates custom thenables asynchronously for fulfillment, rejection, and throws", async () => {
    let settled = false;
    const fulfilling = nullPrototypeThenable(() => Promise.resolve("custom"));
    const pending = pendingOf(fulfilling);

    assert.ok(pending instanceof Promise);
    void pending.then(() => {
      settled = true;
    });
    assert.equal(settled, false);
    assert.equal(await pending, "custom");
    assert.equal(
      await continueWith(fulfilling, (value) => `${value}:mapped`),
      "custom:mapped",
    );

    const rejecting = nullPrototypeThenable(() =>
      Promise.reject(new Error("thenable rejected")),
    );
    await assert.rejects(
      async () => continueWith(rejecting, () => "unreachable"),
      /thenable rejected/,
    );

    const throwing = nullPrototypeThenable(() => {
      throw new Error("sync then throw");
    });
    await assert.rejects(async () => pendingOf(throwing), /sync then throw/);
  });
});
