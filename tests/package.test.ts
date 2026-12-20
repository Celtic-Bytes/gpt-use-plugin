import { it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { COMMAND, COMMAND_NAME, PLUGIN_ID } from "../src/ids.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsed package.json is loosely typed on purpose
function readPackageJson(): Record<string, any> {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsed package-lock.json is loosely typed on purpose
function readLockfile(): Record<string, any> {
  return JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
}

it("package.json: ./tui export resolves to an existing src/tui.tsx", () => {
  const pkg = readPackageJson();
  expect(pkg.name).toBe("opencode-openai-use");
  // Stable vX.Y.Z release tags must map to a plain version with no leading zeros.
  expect(pkg.version).toMatch(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  expect(pkg.type).toBe("module");
  expect(pkg.exports["./tui"]).toBe("./src/tui.tsx");
  expect(existsSync(join(root, "src/tui.tsx"))).toBeTruthy();
});

it("package-lock.json: version stays coherent with package.json", () => {
  const pkg = readPackageJson();
  const lock = readLockfile();
  expect(lock.version).toBe(pkg.version);
  expect(lock.packages[""].version).toBe(pkg.version);
});

it("package-lock.json: the root package license stays coherent with package.json", () => {
  const pkg = readPackageJson();
  const lock = readLockfile();
  expect(lock.packages[""].license).toBe(pkg.license);
});

it("package.json: only src ships; no prototype or tests in files", () => {
  const pkg = readPackageJson();
  expect(pkg.files).toEqual(["src"]);
  expect(!JSON.stringify(pkg.files).includes("prototype")).toBeTruthy();
  expect(!JSON.stringify(pkg.files).includes("tests")).toBeTruthy();
});

it("package.json: peer and runtime dependencies", () => {
  const pkg = readPackageJson();
  expect(pkg.dependencies["@opencode/plugin"]).toBe("2.4.2");
  expect(pkg.dependencies["@opencode/client"]).toBe("2.4.2");
  expect(pkg.peerDependencies["@opentui/core"]).toBeTruthy();
  expect(pkg.peerDependencies["@opentui/solid"]).toBeTruthy();
  expect(pkg.peerDependencies["solid-js"]).toBeTruthy();
});

it("ids: the emitted command identifier is stable and matches the docs", () => {
  expect(PLUGIN_ID).toBe("opencode-openai-use");
  expect(COMMAND_NAME).toBe("openai-use");
  expect(COMMAND).toBe("/openai-use");
});
