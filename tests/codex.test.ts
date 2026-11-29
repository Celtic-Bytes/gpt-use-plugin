import assert from "node:assert/strict";
import { homedir } from "node:os";
import { test } from "node:test";
import {
  CODEX_CLIENT_INFO,
  MAX_LINE_BYTES,
  MAX_TOTAL_BYTES,
  buildCodexEnv,
  parseRateLimitsPayload,
  readCodexQuota,
  type CodexChildLike,
  type CodexQuotaReadOptions,
  type CodexSpawnOptions,
} from "../src/codex.ts";

const NOW = 1_700_000_000_000;

/** Scripted fake for the Codex app-server child (test-only; never a real request). */
function makeFakeChild() {
  const sent: string[] = [];
  const killedWith: NodeJS.Signals[] = [];
  let destroyed = 0;
  let spawnInfo: { command: string; args: readonly string[]; options: CodexSpawnOptions } | undefined;
  const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
  const emit = (target: string, event: string, ...args: unknown[]): void => {
    for (const cb of listeners[`${target}:${event}`] ?? []) cb(...args);
  };
  const attach = (target: string, event: string, cb: unknown): void => {
    (listeners[`${target}:${event}`] ??= []).push(cb as (...args: unknown[]) => void);
  };
  const child: CodexChildLike = {
    stdin: {
      write(chunk: string) {
        sent.push(chunk);
        return true;
      },
      on: (_event, cb) => attach("stdin", "error", cb),
      destroy() {
        destroyed += 1;
      },
    },
    stdout: {
      on: (event, cb) => attach("stdout", event, cb),
      destroy() {
        destroyed += 1;
      },
    },
    stderr: {
      on: (event, cb) => attach("stderr", event, cb),
      destroy() {
        destroyed += 1;
      },
    },
    kill(signal) {
      killedWith.push(signal ?? "SIGTERM");
      return true;
    },
    on: (event, cb) => attach("child", event, cb),
  };
  const spawn = (_command: string, args: readonly string[], options: CodexSpawnOptions) => {
    spawnInfo = { command: _command, args, options };
    return child;
  };
  return {
    child,
    spawn,
    sent,
    killedWith,
    get destroyedCount() {
      return destroyed;
    },
    get spawnInfo() {
      return spawnInfo;
    },
    emitLine(msg: unknown): void {
      const text = typeof msg === "string" ? msg : JSON.stringify(msg);
      emit("stdout", "data", text + "\n");
    },
    emitData(text: string): void {
      emit("stdout", "data", text);
    },
    emitExit(): void {
      emit("child", "exit", null, null);
    },
    emitError(code?: string): void {
      emit("child", "error", Object.assign(new Error("fake spawn error"), code ? { code } : {}));
    },
    emitStdinError(): void {
      emit("stdin", "error", new Error("EPIPE"));
    },
  };
}

type Fake = ReturnType<typeof makeFakeChild>;

function baseOptions(fake: Fake): CodexQuotaReadOptions {
  return {
    enabled: true,
    spawn: fake.spawn,
    env: {},
    now: () => NOW,
    deadlineMs: 2000,
  };
}

/** Drive the full happy sequence and return the pending result. */
function driveHappy(fake: Fake, opts: CodexQuotaReadOptions = baseOptions(fake)) {
  const promise = readCodexQuota(opts);
  fake.emitLine({ id: 1, result: { platformFamily: "linux", platformOs: "linux" } });
  fake.emitLine({
    id: 2,
    result: { account: { type: "chatgpt", email: "user@example.com", planType: "pro" }, requiresOpenaiAuth: true },
  });
  fake.emitLine({
    id: 3,
    result: {
      rateLimits: {
        limitId: "codex",
        limitName: null,
        primary: { usedPercent: 25, windowDurationMins: 15, resetsAt: 1730947200 },
        secondary: null,
        rateLimitReachedType: null,
      },
      rateLimitsByLimitId: {
        codex: { limitId: "codex", limitName: null, primary: { usedPercent: 25, windowDurationMins: 15, resetsAt: 1730947200 } },
        codex_other: { limitId: "codex_other", limitName: "codex_other", primary: { usedPercent: 42, windowDurationMins: 60, resetsAt: 1730950800 } },
      },
      rateLimitResetCredits: {
        availableCount: 2,
        credits: [{ id: "RateLimitResetCredit_1", title: "Rate-limit reset", expiresAt: 1784246400 }],
      },
    },
  });
  return promise;
}

function sentMessages(fake: Fake) {
  return fake.sent.map((line) => JSON.parse(line.trim()) as Record<string, any>);
}

test("happy path: JSONL framing, normalization, and exact method set", async () => {
  const fake = makeFakeChild();
  const result = await driveHappy(fake);
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error("unreachable");
  assert.equal(result.data.label, "Local Codex account");
  assert.equal(result.data.retrievedAt, NOW);
  assert.equal(result.data.windows.length, 2);
  assert.deepEqual(result.data.windows[0], {
    limitId: "codex",
    role: "primary",
    usedPercent: 25,
    windowDurationMins: 15,
    resetsAt: 1730947200,
  });
  assert.deepEqual(result.data.windows[1], {
    limitId: "codex_other",
    role: "primary",
    limitName: "codex_other",
    usedPercent: 42,
    windowDurationMins: 60,
    resetsAt: 1730950800,
  });

  // No secrets or user details leak into the result.
  const json = JSON.stringify(result);
  assert.ok(!json.includes("user@example.com"));
  assert.ok(!json.includes("planType"));
  assert.ok(!json.includes("RateLimitResetCredit"));

  // Only the documented methods are ever sent; no inference/login/threads.
  const messages = sentMessages(fake);
  assert.deepEqual(
    messages.map((m) => m.method),
    ["initialize", "initialized", "account/read", "account/rateLimits/read"],
  );
  assert.deepEqual(messages[0].id, 1);
  assert.deepEqual(messages[0].params.clientInfo, { ...CODEX_CLIENT_INFO });
  // Exact documented shapes: `initialized` is sent with `params: {}` as in
  // the docs examples; no-param methods omit `params` entirely.
  assert.deepEqual(messages[1], { method: "initialized", params: {} });
  assert.deepEqual(messages[2], { method: "account/read", id: 2, params: { refreshToken: false } });
  assert.deepEqual(messages[3], { method: "account/rateLimits/read", id: 3 });

  // Cleanup: child killed, all three streams destroyed.
  assert.ok(fake.killedWith.includes("SIGKILL"));
  assert.ok(fake.destroyedCount >= 3);
});

test("happy path: spawn uses fixed command/args, no shell, user home cwd, allowlisted env", async () => {
  const fake = makeFakeChild();
  await driveHappy(fake, {
    ...baseOptions(fake),
    env: {
      PATH: "/usr/bin",
      HOME: "/root",
      CODEX_HOME: "/root/.codex",
      LANG: "es_ES.UTF-8",
      OPENAI_API_KEY: "sk-test-must-not-leak",
      CODEX_BACKEND_URL: "http://evil.example",
    },
  });
  const info = fake.spawnInfo;
  assert.ok(info, "spawn must be called");
  assert.equal(info.command, "codex");
  assert.deepEqual([...info.args], ["app-server", "--listen", "stdio://"]);
  assert.equal(info.options.cwd, homedir());
  assert.deepEqual(info.options.stdio, ["pipe", "pipe", "pipe"]);
  const env = info.options.env;
  assert.equal(env.PATH, "/usr/bin");
  assert.equal(env.HOME, "/root");
  assert.equal(env.CODEX_HOME, "/root/.codex");
  assert.equal(env.LANG, "es_ES.UTF-8");
  assert.ok(!("OPENAI_API_KEY" in env), "credential env must not be copied");
  assert.ok(!("CODEX_BACKEND_URL" in env), "arbitrary backend URL env must not be copied");
});

test("disabled: no spawn happens when the option is not exactly true", async () => {
  const cases: unknown[] = [undefined, false, "true", 1];
  for (const enabled of cases) {
    const fake = makeFakeChild();
    const result = await readCodexQuota({ ...baseOptions(fake), enabled: enabled as boolean | undefined });
    assert.deepEqual(result, { ok: false, reason: "disabled" });
    assert.equal(fake.spawnInfo, undefined);
    assert.equal(fake.sent.length, 0);
  }
});

test("spawn failure: ENOENT reports executable-unavailable and cleans up", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  setImmediate(() => fake.emitError("ENOENT"));
  const result = await promise;
  assert.deepEqual(result, { ok: false, reason: "executable-unavailable" });
  assert.ok(fake.killedWith.includes("SIGKILL"));
  assert.ok(fake.destroyedCount >= 3);
});

test("not chatgpt: apiKey account stops before rateLimits/read", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  fake.emitLine({ id: 1, result: {} });
  fake.emitLine({ id: 2, result: { account: { type: "apiKey" }, requiresOpenaiAuth: true } });
  const result = await promise;
  assert.deepEqual(result, { ok: false, reason: "not-chatgpt" });
  assert.deepEqual(
    sentMessages(fake).map((m) => m.method),
    ["initialize", "initialized", "account/read"],
  );
});

test("not chatgpt: null account (never signed in) reports not-chatgpt", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  fake.emitLine({ id: 1, result: {} });
  fake.emitLine({ id: 2, result: { account: null, requiresOpenaiAuth: true } });
  const result = await promise;
  assert.deepEqual(result, { ok: false, reason: "not-chatgpt" });
});

test("no quota data: empty rateLimits result reports no-quota-data", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  fake.emitLine({ id: 1, result: {} });
  fake.emitLine({ id: 2, result: { account: { type: "chatgpt" }, requiresOpenaiAuth: true } });
  fake.emitLine({ id: 3, result: {} });
  const result = await promise;
  assert.deepEqual(result, { ok: false, reason: "no-quota-data" });
});

test("deadline: silence fails closed and kills the child", async () => {
  const fake = makeFakeChild();
  const started = Date.now();
  const result = await readCodexQuota({ ...baseOptions(fake), deadlineMs: 60 });
  const elapsed = Date.now() - started;
  assert.deepEqual(result, { ok: false, reason: "failed" });
  assert.ok(elapsed < 2000, `should fail fast, took ${elapsed}ms`);
  assert.ok(fake.killedWith.includes("SIGKILL"));
  assert.ok(fake.destroyedCount >= 3);
});

test("response error fails closed", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  fake.emitLine({ id: 1, error: { code: -32600, message: "Not initialized" } });
  const result = await promise;
  assert.deepEqual(result, { ok: false, reason: "failed" });
});

test("server-initiated request fails closed (we never answer it)", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  fake.emitLine({ id: 1, result: {} });
  fake.emitLine({ method: "item/permissions/requestApproval", id: 99, params: {} });
  const result = await promise;
  assert.deepEqual(result, { ok: false, reason: "failed" });
  assert.ok(!fake.sent.some((line) => line.includes("requestApproval")));
});

test("unsolicited notifications are ignored", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  fake.emitLine({ method: "account/updated", params: { authMode: "chatgpt", planType: null } });
  fake.emitLine({ id: 1, result: {} });
  fake.emitLine({ method: "account/rateLimits/updated", params: { rateLimits: { limitId: "codex" } } });
  fake.emitLine({ id: 2, result: { account: { type: "chatgpt" }, requiresOpenaiAuth: true } });
  fake.emitLine({ id: 3, result: { rateLimits: { limitId: "codex", primary: { usedPercent: 10, windowDurationMins: 5, resetsAt: 1730947200 } } } });
  const result = await promise;
  assert.equal(result.ok, true);
});

test("invalid JSON lines are skipped safely", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  fake.emitLine("this is not json");
  fake.emitLine("{broken");
  fake.emitLine({ id: 1, result: {} });
  fake.emitLine("log noise line");
  fake.emitLine({ id: 2, result: { account: { type: "chatgpt" }, requiresOpenaiAuth: true } });
  fake.emitLine({ id: 3, result: { rateLimitsByLimitId: { codex: { limitId: "codex", primary: { usedPercent: 1, resetsAt: 1730947200 } } } } });
  const result = await promise;
  assert.equal(result.ok, true);
});

test("bounds: an oversized single line fails closed", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  fake.emitData("x".repeat(MAX_LINE_BYTES + 1) + "\n");
  const result = await promise;
  assert.deepEqual(result, { ok: false, reason: "failed" });
  assert.ok(fake.killedWith.includes("SIGKILL"));
});

test("bounds: cumulative stdout over the cap fails closed", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  const chunk = "a".repeat(1024) + "\n";
  for (let i = 0; i < Math.ceil(MAX_TOTAL_BYTES / 1025) + 2; i++) {
    fake.emitData(chunk);
  }
  const result = await promise;
  assert.deepEqual(result, { ok: false, reason: "failed" });
  assert.ok(fake.killedWith.includes("SIGKILL"));
});

test("bounds: a line split across chunks reassembles before parsing", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  fake.emitData('{"id":1,"res');
  fake.emitData('ult":{"ok":true}}\n');
  fake.emitLine({ id: 2, result: { account: { type: "chatgpt" }, requiresOpenaiAuth: true } });
  fake.emitLine({ id: 3, result: { rateLimits: { limitId: "codex", primary: { usedPercent: 3, resetsAt: 1730947200 } } } });
  const result = await promise;
  assert.equal(result.ok, true);
});

test("stdin EPIPE fails closed and cleans up", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  setImmediate(() => fake.emitStdinError());
  const result = await promise;
  assert.deepEqual(result, { ok: false, reason: "failed" });
  assert.ok(fake.killedWith.includes("SIGKILL"));
});

test("early exit before completion fails closed", async () => {
  const fake = makeFakeChild();
  const promise = readCodexQuota(baseOptions(fake));
  setImmediate(() => fake.emitExit());
  const result = await promise;
  assert.deepEqual(result, { ok: false, reason: "failed" });
});

test("pre-aborted signal fails without spawning", async () => {
  const controller = new AbortController();
  controller.abort();
  const fake = makeFakeChild();
  const result = await readCodexQuota({ ...baseOptions(fake), signal: controller.signal });
  assert.deepEqual(result, { ok: false, reason: "failed" });
  assert.equal(fake.spawnInfo, undefined);
});

test("abort during the read fails and cleans up", async () => {
  const fake = makeFakeChild();
  const controller = new AbortController();
  const promise = readCodexQuota({ ...baseOptions(fake), signal: controller.signal });
  fake.emitLine({ id: 1, result: {} });
  setImmediate(() => controller.abort());
  const result = await promise;
  assert.deepEqual(result, { ok: false, reason: "failed" });
  assert.ok(fake.killedWith.includes("SIGKILL"));
});

test("windows: codex.exe without shell and Windows env allowlist", async () => {
  const fake = makeFakeChild();
  await driveHappy(fake, {
    ...baseOptions(fake),
    platform: "win32",
    env: {
      Path: "C:\\Program Files\\nodejs",
      USERPROFILE: "C:\\Users\\dev",
      APPDATA: "C:\\Users\\dev\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\dev\\AppData\\Local",
      SystemRoot: "C:\\Windows",
      OPENAI_API_KEY: "sk-test-must-not-leak",
    },
  });
  const info = fake.spawnInfo;
  assert.ok(info);
  assert.equal(info.command, "codex.exe");
  assert.equal(info.options.env.Path, "C:\\Program Files\\nodejs");
  assert.equal(info.options.env.USERPROFILE, "C:\\Users\\dev");
  assert.equal(info.options.env.SystemRoot, "C:\\Windows");
  assert.ok(!("OPENAI_API_KEY" in info.options.env));
  assert.ok(!("XDG_CONFIG_HOME" in info.options.env));
});

test("buildCodexEnv: POSIX allowlist keeps only allowed names", () => {
  const out = buildCodexEnv(
    {
      PATH: "/bin",
      HOME: "/root",
      XDG_CONFIG_HOME: "/root/.config",
      XDG_DATA_HOME: "/root/.local/share",
      XDG_STATE_HOME: "/root/.local/state",
      XDG_CACHE_HOME: "/root/.cache",
      XDG_RUNTIME_DIR: "/run/user/1000",
      CODEX_HOME: "/root/.codex",
      LANG: "fr_FR.UTF-8",
      LC_ALL: "fr_FR.UTF-8",
      LC_MESSAGES: "fr_FR.UTF-8",
      OPENAI_API_KEY: "sk-nope",
      CODEX_BACKEND_URL: "http://nope",
      AWS_SECRET_ACCESS_KEY: "nope",
    },
    "linux",
  );
  assert.deepEqual(Object.keys(out).sort(), [
    "CODEX_HOME",
    "HOME",
    "LANG",
    "LC_ALL",
    "LC_MESSAGES",
    "PATH",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_RUNTIME_DIR",
    "XDG_STATE_HOME",
  ]);
});

test("parseRateLimitsPayload: prefers the multi-bucket map (no duplicate fallback)", () => {
  const windows = parseRateLimitsPayload({
    rateLimits: { limitId: "codex", primary: { usedPercent: 1, resetsAt: 10 } },
    rateLimitsByLimitId: {
      codex: { limitId: "codex", primary: { usedPercent: 25, resetsAt: 11 } },
      extra: { limitId: "extra", primary: { usedPercent: 50, resetsAt: 12 } },
    },
  });
  assert.deepEqual(
    windows.map((w) => w.limitId),
    ["codex", "extra"],
  );
  assert.equal(windows[0].usedPercent, 25);
});

test("parseRateLimitsPayload: falls back to the single-bucket view when the map is absent", () => {
  const windows = parseRateLimitsPayload({
    rateLimits: { limitId: "codex", primary: { usedPercent: 100, windowDurationMins: 30, resetsAt: 1730947200 } },
  });
  assert.equal(windows.length, 1);
  assert.equal(windows[0].limitId, "codex");
  assert.equal(windows[0].usedPercent, 100);
  assert.equal(windows[0].windowDurationMins, 30);
});

test("parseRateLimitsPayload: 100 used stays 100 (display derives 0 remaining)", () => {
  const windows = parseRateLimitsPayload({
    rateLimits: { limitId: "codex", primary: { usedPercent: 100, windowDurationMins: 15, resetsAt: 1730947200 } },
  });
  assert.equal(windows[0].usedPercent, 100);
});

test("parseRateLimitsPayload: unknown values stay unknown, never fabricated", () => {
  const windows = parseRateLimitsPayload({
    rateLimitsByLimitId: {
      a: { limitId: "a", primary: { usedPercent: Number.NaN, windowDurationMins: -5, resetsAt: "soon" } },
      b: { limitId: "b", primary: { usedPercent: 150 } },
      c: { limitId: "c", primary: {} },
      d: { limitId: "d", primary: { usedPercent: null, windowDurationMins: 60, resetsAt: 1730947200 } },
    },
  });
  // a: all unusable -> dropped. b: usedPercent out of range -> null but the
  // bucket is unusable without any other field -> dropped. c: empty -> dropped.
  // d: usedPercent unknown (null) but a real window/reset is retained.
  assert.equal(windows.length, 1);
  assert.equal(windows[0].limitId, "d");
  assert.equal(windows[0].usedPercent, null);
  assert.equal(windows[0].windowDurationMins, 60);
  assert.equal(windows[0].resetsAt, 1730947200);
});

test("parseRateLimitsPayload: unsafe limit ids are sanitized and bounded", () => {
  const windows = parseRateLimitsPayload({
    rateLimitsByLimitId: {
      "weird!! id": { limitId: "weird!! id", primary: { usedPercent: 1, resetsAt: 1 } },
      "\u001b[31mansi\u001b[0m": { limitId: "\u001b[31mansi\u001b[0m", primary: { usedPercent: 2, resetsAt: 2 } },
    },
  });
  assert.deepEqual(
    windows.map((w) => w.limitId),
    ["weirdid", "31mansi0m"],
  );
  for (const w of windows) {
    assert.match(w.limitId, /^[A-Za-z0-9_-]{1,32}$/);
  }
});

test("parseRateLimitsPayload: duplicate sanitized ids get unique stable suffixes", () => {
  const windows = parseRateLimitsPayload({
    rateLimitsByLimitId: {
      "a!!": { limitId: "a", primary: { usedPercent: 1, resetsAt: 1 } },
      "a??": { limitId: "a", primary: { usedPercent: 2, resetsAt: 2 } },
    },
  });
  assert.deepEqual(
    windows.map((w) => w.limitId),
    ["a", "a-2"],
  );
});

test("parseRateLimitsPayload: row count is bounded", () => {
  const map: Record<string, unknown> = {};
  for (let i = 0; i < 20; i++) {
    map[`b${i}`] = { limitId: `b${i}`, primary: { usedPercent: i, resetsAt: i + 1 } };
  }
  const windows = parseRateLimitsPayload({ rateLimitsByLimitId: map });
  assert.ok(windows.length <= 8);
});

// ---------------------------------------------------------------- regression:
// The published payload emits `primary` AND `secondary` on the SAME bucket
// (https://developers.openai.com/codex/app-server, "6) Rate limits
// (ChatGPT)"): the 5h window plus the weekly window. A normalizer that reads
// only `.primary` silently drops the weekly window.

test("parseRateLimitsPayload: same-bucket primary+secondary yields both windows (regression)", () => {
  const windows = parseRateLimitsPayload({
    rateLimits: {
      limitId: "codex",
      primary: { usedPercent: 72, windowDurationMins: 300 },
      secondary: { usedPercent: 29, windowDurationMins: 10080 },
    },
  });
  assert.equal(windows.length, 2);
  assert.deepEqual(
    windows.map((w) => [w.limitId, w.role, w.usedPercent, w.windowDurationMins]),
    [
      ["codex", "primary", 72, 300],
      ["codex", "secondary", 29, 10080],
    ],
  );
});

test("parseRateLimitsPayload: published shape keeps both roles on one bucket (no map/single duplication)", () => {
  const bucket = {
    limitId: "codex",
    limitName: null,
    primary: { usedPercent: 72, windowDurationMins: 300, resetsAt: 1730947200 },
    secondary: { usedPercent: 29, windowDurationMins: 10080, resetsAt: 1730950800 },
  };
  const windows = parseRateLimitsPayload({
    rateLimits: bucket,
    rateLimitsByLimitId: { codex: bucket },
  });
  assert.equal(windows.length, 2, "multi-bucket view preferred; the single view must not duplicate it");
  assert.deepEqual(
    windows.map((w) => [w.limitId, w.role, w.usedPercent, w.windowDurationMins, w.resetsAt]),
    [
      ["codex", "primary", 72, 300, 1730947200],
      ["codex", "secondary", 29, 10080, 1730950800],
    ],
  );
});

test("parseRateLimitsPayload: secondary-only bucket (primary null) keeps the secondary window", () => {
  const windows = parseRateLimitsPayload({
    rateLimitsByLimitId: {
      codex: { limitId: "codex", primary: null, secondary: { usedPercent: 10, windowDurationMins: 10080 } },
    },
  });
  assert.equal(windows.length, 1);
  assert.deepEqual([windows[0].limitId, windows[0].role, windows[0].usedPercent], ["codex", "secondary", 10]);
});

test("parseRateLimitsPayload: multi-bucket preferred only when usable; unusable map falls back to single view", () => {
  const windows = parseRateLimitsPayload({
    rateLimits: { limitId: "codex", primary: { usedPercent: 40, windowDurationMins: 300 } },
    rateLimitsByLimitId: {
      codex: { limitId: "codex", primary: {}, secondary: null },
    },
  });
  assert.equal(windows.length, 1);
  assert.deepEqual([windows[0].limitId, windows[0].role, windows[0].usedPercent], ["codex", "primary", 40]);
});

test("parseRateLimitsPayload: window identity is stable per bucket+role", () => {
  const payload = {
    rateLimitsByLimitId: {
      codex: { limitId: "codex", primary: { usedPercent: 1, windowDurationMins: 300 }, secondary: { usedPercent: 2, windowDurationMins: 10080 } },
      other: { limitId: "other", primary: { usedPercent: 3, windowDurationMins: 60 } },
    },
  };
  const first = parseRateLimitsPayload(payload).map((w) => `${w.limitId}:${w.role}`);
  const second = parseRateLimitsPayload(payload).map((w) => `${w.limitId}:${w.role}`);
  assert.deepEqual(first, ["codex:primary", "codex:secondary", "other:primary"]);
  assert.deepEqual(first, second, "stable across calls");
});

test("parseRateLimitsPayload: cap counts both roles per bucket; no duplicate windows", () => {
  const map: Record<string, unknown> = {};
  for (let i = 0; i < 10; i++) {
    map[`b${i}`] = {
      limitId: `b${i}`,
      primary: { usedPercent: i, windowDurationMins: 300 },
      secondary: { usedPercent: i + 1, windowDurationMins: 10080 },
    };
  }
  const windows = parseRateLimitsPayload({ rateLimitsByLimitId: map });
  assert.ok(windows.length <= 8);
  const keys = new Set(windows.map((w) => `${w.limitId}:${w.role}`));
  assert.equal(keys.size, windows.length, "no duplicate windows");
});

test("parseRateLimitsPayload: unknown per sub-window stays null, never coerced to 0", () => {
  const windows = parseRateLimitsPayload({
    rateLimitsByLimitId: {
      codex: {
        limitId: "codex",
        primary: { usedPercent: 0, windowDurationMins: 300 },
        secondary: { usedPercent: null, windowDurationMins: 10080 },
      },
    },
  });
  assert.equal(windows.length, 2);
  assert.equal(windows[0].usedPercent, 0, "a real zero is retained as zero");
  assert.equal(windows[1].usedPercent, null, "unknown stays unknown");
});
