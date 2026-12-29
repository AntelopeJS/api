import assert from "node:assert";
import { Events } from "@antelopejs/interface-core/modules";

import { watchModulesLifecycle } from "../startup-gate";
import { destroy, provide } from "../index";
import {
  closeServer,
  occupyPort,
  restoreServersAfterEach,
  singleServerConfig,
  stubRuntime,
} from "./listen-fixture";

const PROVIDED_PORT = 25500;

describe("Destroying a module that never started", () => {
  beforeEach(() => {
    stubRuntime(false);
  });

  after(() => {
    watchModulesLifecycle();
    Events.ModulesStarted.emit();
  });

  restoreServersAfterEach();

  it("releases the port bound while providing config variables", async () => {
    await provide(singleServerConfig(PROVIDED_PORT));

    await destroy();

    await assert.doesNotReject(occupyPort(PROVIDED_PORT).then(closeServer));
  });
});
