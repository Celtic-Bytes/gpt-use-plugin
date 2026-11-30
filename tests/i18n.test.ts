import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CATALOGS,
  SUPPORTED_LOCALES,
  createLocalizer,
  matchTag,
  normalizeTag,
  resolveLocale,
  type CatalogKey,
} from "../src/i18n.ts";

test("normalizeTag: underscore, case, and env encoding variants", () => {
  assert.equal(normalizeTag("fr_FR.UTF-8"), "fr-fr");
  assert.equal(normalizeTag("es_MX"), "es-mx");
  assert.equal(normalizeTag("  ES-mx  "), "es-mx");
  assert.equal(normalizeTag("de-DE@UTF-8"), "de-de");
  assert.equal(normalizeTag("C"), null);
  assert.equal(normalizeTag("POSIX"), null);
  assert.equal(normalizeTag("en_US.ISO-8859-1"), "en-us");
  assert.equal(normalizeTag(123), null);
  assert.equal(normalizeTag(undefined), null);
});

test("matchTag: exact, base-code, and region matching; unsupported falls out", () => {
  assert.equal(matchTag("en"), "en");
  assert.equal(matchTag("es"), "es");
  assert.equal(matchTag("fr"), "fr");
  assert.equal(matchTag("es-mx"), "es");
  assert.equal(matchTag("fr-fr"), "fr");
  assert.equal(matchTag("en-us"), "en");
  assert.equal(matchTag("de-de"), null);
  assert.equal(matchTag(null), null);
});

test("resolveLocale: explicit supported option wins; unsupported options fall through to auto detection", () => {
  assert.equal(resolveLocale("es", {}), "es");
  assert.equal(resolveLocale("ES_MX", {}), "es");
  assert.equal(resolveLocale("fr_FR.UTF-8", {}), "fr");
  assert.equal(resolveLocale("en-US", {}), "en");
  // Explicit but unsupported: the host launch locale is consulted (the
  // option does not dead-end at English).
  assert.equal(resolveLocale("de-DE", { LANG: "es_ES.UTF-8" }), "es");
  assert.equal(resolveLocale("de-DE", { LC_ALL: "fr_FR.UTF-8" }), "fr");
  // ...and with no launch locale, the Intl runtime locale is the source.
  const runtime = matchTag(normalizeTag(Intl.DateTimeFormat().resolvedOptions().locale)) ?? "en";
  assert.equal(resolveLocale("de", {}), runtime);
  assert.equal(resolveLocale("garbage!!", {}), runtime);
});

test("resolveLocale: auto and unset detect from host launch locale with LC_ALL priority", () => {
  assert.equal(resolveLocale("auto", { LC_ALL: "fr_FR.UTF-8", LC_MESSAGES: "de_DE.UTF-8", LANG: "es_ES.UTF-8" }), "fr");
  assert.equal(resolveLocale(undefined, { LC_MESSAGES: "es_MX", LANG: "fr_FR.UTF-8" }), "es");
  assert.equal(resolveLocale("auto", { LANG: "fr" }), "fr");
  // No launch locale variables: the Intl runtime locale is the detection source.
  const runtime = matchTag(normalizeTag(Intl.DateTimeFormat().resolvedOptions().locale)) ?? "en";
  assert.equal(resolveLocale(undefined, {}), runtime);
});

test("resolveLocale: LC_ALL overrides lower categories, even when unsupported", () => {
  // Effective host language is German (unsupported): falls to English. The
  // lower-priority Spanish LANG must not be consulted (no guessing).
  assert.equal(resolveLocale("auto", { LC_ALL: "de_DE.UTF-8", LANG: "es_ES.UTF-8" }), "en");
  // Same rule one level down: LC_MESSAGES set to an unsupported language
  // beats LANG.
  assert.equal(resolveLocale("auto", { LC_MESSAGES: "de_DE.UTF-8", LANG: "es_ES.UTF-8" }), "en");
  // C/POSIX are treated as absent, so LANG is used.
  assert.equal(resolveLocale("auto", { LC_ALL: "C", LC_MESSAGES: "POSIX", LANG: "es_ES.UTF-8" }), "es");
});

test("resolveLocale: Intl runtime locale is the last detection source", () => {
  const runtime = Intl.DateTimeFormat().resolvedOptions().locale;
  const expected = matchTag(normalizeTag(runtime)) ?? "en";
  assert.equal(resolveLocale("auto", {}), expected);
});

test("catalogs: every locale has exactly the English key set", () => {
  const enKeys = Object.keys(CATALOGS.en).sort();
  assert.ok(enKeys.length > 20, "catalog should be substantial");
  for (const locale of SUPPORTED_LOCALES) {
    assert.deepEqual(Object.keys(CATALOGS[locale]).sort(), enKeys, `locale ${locale} keys`);
  }
});

test("catalogs: no empty strings and the command is always /openai-use", () => {
  for (const locale of SUPPORTED_LOCALES) {
    for (const [key, value] of Object.entries(CATALOGS[locale])) {
      assert.ok(value.trim().length > 0, `${locale}.${key} must not be empty`);
    }
    assert.equal(CATALOGS[locale].command, "/openai-use");
  }
});

test("localizer: translations and template substitution", () => {
  const en = createLocalizer("en");
  const es = createLocalizer("es");
  const fr = createLocalizer("fr");
  assert.equal(en.t("sidebarTitle"), "ChatGPT quota");
  assert.equal(es.t("sidebarTitle"), "Cuota de ChatGPT");
  assert.equal(fr.t("sidebarTitle"), "Quota ChatGPT");
  assert.equal(en.tf("remaining", { pct: 28 }), "28% remaining");
  assert.equal(es.tf("remaining", { pct: 28 }), "28% restante");
  assert.equal(fr.tf("remaining", { pct: 28 }), "28% restant");
  // Missing variables leave the placeholder intact rather than crashing.
  assert.equal(en.tf("remaining", {}), "{pct}% remaining");
});

test("localizer: Intl number, currency, and token formatting", () => {
  const en = createLocalizer("en");
  const es = createLocalizer("es");
  assert.equal(en.formatNumber(1234567), "1,234,567");
  assert.equal(es.formatNumber(1234567), "1.234.567");
  assert.equal(en.formatUSD(12.5), "$12.50");
  assert.equal(en.formatTokens(1234567), "1.2M");
  assert.equal(en.formatTokens(950), "950");
  // Non-finite values are reported as unknown, never fabricated.
  assert.equal(en.formatNumber(Number.NaN), en.t("unknown"));
  assert.equal(en.formatUSD(Infinity), en.t("unknown"));
});

test("localizer: duration formatting uses at most two leading units, no months", () => {
  const en = createLocalizer("en");
  const es = createLocalizer("es");
  assert.equal(en.formatDuration(0), "0s");
  assert.equal(en.formatDuration(45_000), "45s");
  assert.equal(en.formatDuration(6_120_000), "1h 42min");
  assert.equal(en.formatDuration(288_000_000), "3d 8h");
  // 30 days is shown as days, never as a calendar month.
  assert.equal(en.formatDuration(30 * 86_400_000), "30d");
  assert.equal(es.formatDuration(6_120_000), "1h 42min");
  assert.equal(en.formatDuration(Number.NaN), en.t("unknown"));
  assert.equal(en.formatDuration(-1), en.t("unknown"));
});

test("localizer: countdown from Unix seconds", () => {
  const en = createLocalizer("en");
  const now = 1_730_943_600_000; // 2025-01-06T12:00:00Z
  assert.equal(en.formatCountdown(1_730_947_200, now), "resets in 1h");
  assert.equal(en.formatCountdown(1_730_943_600, now), en.t("resetNow"));
  assert.equal(en.formatCountdown(1_730_943_500, now), en.t("resetNow"));
  assert.equal(en.formatCountdown(Number.NaN, now), en.t("unknown"));
});

test("localizer: absolute date-time formatting uses the locale", () => {
  const en = createLocalizer("en");
  const fr = createLocalizer("fr");
  // 1_730_947_200s is Nov 7, 2024 18:40 UTC; the local year is 2024 in any zone.
  const enText = en.formatDateTime(1_730_947_200);
  const frText = fr.formatDateTime(1_730_947_200);
  assert.ok(enText.includes("2024"), `en date should contain the year: ${enText}`);
  assert.notEqual(enText, frText, "locale should change the rendering");
  assert.equal(en.formatDateTime(Number.NaN), en.t("unknown"));
});

test("localizer: catalog keys used by formatters exist in every locale", () => {
  const required: CatalogKey[] = [
    "remaining",
    "used",
    "unknown",
    "resetNow",
    "resetsIn",
    "resetUnavailableShort",
    "resetPassedShort",
    "unitDay",
    "unitHour",
    "unitMinute",
    "unitSecond",
  ];
  for (const locale of SUPPORTED_LOCALES) {
    for (const key of required) {
      assert.ok(CATALOGS[locale][key], `${locale}.${key}`);
    }
  }
});
