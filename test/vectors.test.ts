import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, test } from "vitest";

import { runScenario, type Overrides, type Scenario } from "./helpers/runner.js";

const vectorsDir = join(process.cwd(), "docs", "protocol-vectors");
const overrides = JSON.parse(
  readFileSync(join(process.cwd(), "test", "vector-overrides.json"), "utf8"),
) as Overrides;
const knownFailures = JSON.parse(
  readFileSync(join(process.cwd(), "test", "known-failures.json"), "utf8"),
) as Record<string, string>;

const files = readdirSync(vectorsDir)
  .filter((name) => name.endsWith(".json"))
  .sort();

describe("protocol vectors", () => {
  for (const file of files) {
    const scenario = JSON.parse(readFileSync(join(vectorsDir, file), "utf8")) as Scenario;
    const skippedFor = knownFailures[file];
    if (skippedFor !== undefined) {
      test.skip(`${file} — ${scenario.name}`, () => undefined);
      continue;
    }
    test(`${file} — ${scenario.name}`, () => {
      runScenario(file, scenario, overrides);
    });
  }
});
