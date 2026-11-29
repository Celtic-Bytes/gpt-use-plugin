import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { COMMAND, COMMAND_NAME, PLUGIN_ID } from "../src/ids.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function readPackageJson(): Record<string, any> {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
}

test("package.json: ./tui export resolves to an existing src/tui.tsx", () => {
  const pkg = readPackageJson();
  assert.equal(pkg.name, "opencode-openai-use");
  assert.equal(pkg.version, "0.1.0");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.exports["./tui"], "./src/tui.tsx");
  assert.ok(existsSync(join(root, "src/tui.tsx")), "src/tui.tsx must exist");
});

test("package.json: only src ships; no prototype or tests in files", () => {
  const pkg = readPackageJson();
  assert.deepEqual(pkg.files, ["src"]);
  assert.ok(!JSON.stringify(pkg.files).includes("prototype"));
  assert.ok(!JSON.stringify(pkg.files).includes("tests"));
});

test("package.json: peer and runtime dependencies", () => {
  const pkg = readPackageJson();
  assert.equal(pkg.dependencies["@opencode/plugin"], "2.4.2");
  assert.equal(pkg.dependencies["@opencode/client"], "2.4.2");
  assert.ok(pkg.peerDependencies["@opentui/core"]);
  assert.ok(pkg.peerDependencies["@opentui/solid"]);
  assert.ok(pkg.peerDependencies["solid-js"]);
});

test("ids: the emitted command identifier is stable and matches the docs", () => {
  assert.equal(PLUGIN_ID, "opencode-openai-use");
  assert.equal(COMMAND_NAME, "openai-use");
  assert.equal(COMMAND, "/openai-use");
});
