import { expect, test } from "vitest";

import { ENGINE_VERSION } from "../src/engine/index.js";

test("engine version is 0.0.0", () => {
  expect(ENGINE_VERSION).toBe("0.0.0");
});
