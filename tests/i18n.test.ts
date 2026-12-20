import { it, expect } from "vitest";
import {
  CATALOGS,
  SUPPORTED_LOCALES,
  createLocalizer,
  matchTag,
  normalizeTag,
  resolveLocale,
  type CatalogKey,
} from "../src/i18n.ts";

it("normalizeTag: underscore, case, and env encoding variants", () => {
  expect(normalizeTag("fr_FR.UTF-8")).toBe("fr-fr");
  expect(normalizeTag("es_MX")).toBe("es-mx");
  expect(normalizeTag("  ES-mx  ")).toBe("es-mx");
  expect(normalizeTag("de-DE@UTF-8")).toBe("de-de");
  expect(normalizeTag("C")).toBe(null);
  expect(normalizeTag("POSIX")).toBe(null);
  expect(normalizeTag("en_US.ISO-8859-1")).toBe("en-us");
  expect(normalizeTag(123)).toBe(null);
  expect(normalizeTag(undefined)).toBe(null);
});

it("matchTag: exact, base-code, and region matching; unsupported falls out", () => {
  expect(matchTag("en")).toBe("en");
  expect(matchTag("es")).toBe("es");
  expect(matchTag("fr")).toBe("fr");
  expect(matchTag("es-mx")).toBe("es");
  expect(matchTag("fr-fr")).toBe("fr");
  expect(matchTag("en-us")).toBe("en");
  expect(matchTag("de-de")).toBe(null);
  expect(matchTag(null)).toBe(null);
});

it("resolveLocale: explicit supported option wins; unsupported options fall through to auto detection", () => {
  expect(resolveLocale("es", {})).toBe("es");
  expect(resolveLocale("ES_MX", {})).toBe("es");
  expect(resolveLocale("fr_FR.UTF-8", {})).toBe("fr");
  expect(resolveLocale("en-US", {})).toBe("en");
  // Explicit but unsupported: the host launch locale is consulted (the
  // option does not dead-end at English).
  expect(resolveLocale("de-DE", { LANG: "es_ES.UTF-8" })).toBe("es");
  expect(resolveLocale("de-DE", { LC_ALL: "fr_FR.UTF-8" })).toBe("fr");
  // ...and with no launch locale, the Intl runtime locale is the source.
  const runtime = matchTag(normalizeTag(Intl.DateTimeFormat().resolvedOptions().locale)) ?? "en";
  expect(resolveLocale("de", {})).toBe(runtime);
  expect(resolveLocale("garbage!!", {})).toBe(runtime);
});

it("resolveLocale: auto and unset detect from host launch locale with LC_ALL priority", () => {
  expect(
    resolveLocale("auto", {
      LC_ALL: "fr_FR.UTF-8",
      LC_MESSAGES: "de_DE.UTF-8",
      LANG: "es_ES.UTF-8",
    }),
  ).toBe("fr");
  expect(resolveLocale(undefined, { LC_MESSAGES: "es_MX", LANG: "fr_FR.UTF-8" })).toBe("es");
  expect(resolveLocale("auto", { LANG: "fr" })).toBe("fr");
  // No launch locale variables: the Intl runtime locale is the detection source.
  const runtime = matchTag(normalizeTag(Intl.DateTimeFormat().resolvedOptions().locale)) ?? "en";
  expect(resolveLocale(undefined, {})).toBe(runtime);
});

it("resolveLocale: LC_ALL overrides lower categories, even when unsupported", () => {
  // Effective host language is German (unsupported): falls to English. The
  // lower-priority Spanish LANG must not be consulted (no guessing).
  expect(resolveLocale("auto", { LC_ALL: "de_DE.UTF-8", LANG: "es_ES.UTF-8" })).toBe("en");
  // Same rule one level down: LC_MESSAGES set to an unsupported language
  // beats LANG.
  expect(resolveLocale("auto", { LC_MESSAGES: "de_DE.UTF-8", LANG: "es_ES.UTF-8" })).toBe("en");
  // C/POSIX are treated as absent, so LANG is used.
  expect(resolveLocale("auto", { LC_ALL: "C", LC_MESSAGES: "POSIX", LANG: "es_ES.UTF-8" })).toBe(
    "es",
  );
});

it("resolveLocale: Intl runtime locale is the last detection source", () => {
  const runtime = Intl.DateTimeFormat().resolvedOptions().locale;
  const expected = matchTag(normalizeTag(runtime)) ?? "en";
  expect(resolveLocale("auto", {})).toBe(expected);
});

it("catalogs: every locale has exactly the English key set", () => {
  const enKeys = Object.keys(CATALOGS.en).sort();
  expect(enKeys.length > 20).toBeTruthy();
  for (const locale of SUPPORTED_LOCALES) {
    expect(Object.keys(CATALOGS[locale]).sort()).toEqual(enKeys);
  }
});

it("catalogs: no empty strings and the command is always /openai-use", () => {
  for (const locale of SUPPORTED_LOCALES) {
    for (const [_key, value] of Object.entries(CATALOGS[locale])) {
      expect(value.trim().length > 0).toBeTruthy();
    }
    expect(CATALOGS[locale].command).toBe("/openai-use");
  }
});

it("localizer: translations and template substitution", () => {
  const en = createLocalizer("en");
  const es = createLocalizer("es");
  const fr = createLocalizer("fr");
  expect(en.t("sidebarTitle")).toBe("ChatGPT quota");
  expect(es.t("sidebarTitle")).toBe("Cuota de ChatGPT");
  expect(fr.t("sidebarTitle")).toBe("Quota ChatGPT");
  expect(en.tf("remaining", { pct: 28 })).toBe("28% remaining");
  expect(es.tf("remaining", { pct: 28 })).toBe("28% restante");
  expect(fr.tf("remaining", { pct: 28 })).toBe("28% restant");
  // Missing variables leave the placeholder intact rather than crashing.
  expect(en.tf("remaining", {})).toBe("{pct}% remaining");
});

it("localizer: Intl number, currency, and token formatting", () => {
  const en = createLocalizer("en");
  const es = createLocalizer("es");
  expect(en.formatNumber(1234567)).toBe("1,234,567");
  expect(es.formatNumber(1234567)).toBe("1.234.567");
  expect(en.formatUSD(12.5)).toBe("$12.50");
  expect(en.formatTokens(1234567)).toBe("1.2M");
  expect(en.formatTokens(950)).toBe("950");
  // Non-finite values are reported as unknown, never fabricated.
  expect(en.formatNumber(Number.NaN)).toBe(en.t("unknown"));
  expect(en.formatUSD(Infinity)).toBe(en.t("unknown"));
});

it("localizer: duration formatting uses at most two leading units, no months", () => {
  const en = createLocalizer("en");
  const es = createLocalizer("es");
  expect(en.formatDuration(0)).toBe("0s");
  expect(en.formatDuration(45_000)).toBe("45s");
  expect(en.formatDuration(6_120_000)).toBe("1h 42min");
  expect(en.formatDuration(288_000_000)).toBe("3d 8h");
  // 30 days is shown as days, never as a calendar month.
  expect(en.formatDuration(30 * 86_400_000)).toBe("30d");
  expect(es.formatDuration(6_120_000)).toBe("1h 42min");
  expect(en.formatDuration(Number.NaN)).toBe(en.t("unknown"));
  expect(en.formatDuration(-1)).toBe(en.t("unknown"));
});

it("localizer: countdown from Unix seconds", () => {
  const en = createLocalizer("en");
  const now = 1_730_943_600_000; // 2025-01-06T12:00:00Z
  expect(en.formatCountdown(1_730_947_200, now)).toBe("resets in 1h");
  expect(en.formatCountdown(1_730_943_600, now)).toBe(en.t("resetNow"));
  expect(en.formatCountdown(1_730_943_500, now)).toBe(en.t("resetNow"));
  expect(en.formatCountdown(Number.NaN, now)).toBe(en.t("unknown"));
});

it("localizer: absolute date-time formatting uses the locale", () => {
  const en = createLocalizer("en");
  const fr = createLocalizer("fr");
  // 1_730_947_200s is Nov 7, 2024 18:40 UTC; the local year is 2024 in any zone.
  const enText = en.formatDateTime(1_730_947_200);
  const frText = fr.formatDateTime(1_730_947_200);
  expect(enText.includes("2024")).toBeTruthy();
  expect(enText).not.toBe(frText);
  expect(en.formatDateTime(Number.NaN)).toBe(en.t("unknown"));
});

it("localizer: catalog keys used by formatters exist in every locale", () => {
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
      expect(CATALOGS[locale][key]).toBeTruthy();
    }
  }
});

it("catalogs: the quota diagnostic and stale keys exist in every locale", () => {
  const keys: CatalogKey[] = [
    "stateLoading",
    "stateDisabledShort",
    "reasonNoOpenaiLoginShort",
    "reasonApiKeyOnlyShort",
    "reasonIncompatibleOauthShort",
    "reasonSignInShort",
    "staleNote",
    "reasonNoOpenaiLogin",
    "reasonApiKeyOnly",
    "reasonIncompatibleOauth",
    "reasonCredentialLookupFailed",
    "reasonServerError",
    "reasonMalformedPayload",
    "reasonAccessDeniedShort",
    "reasonAuthFailedShort",
    "reasonRateLimitedShort",
    "reasonServerErrorShort",
    "reasonHttpErrorShort",
    "reasonTimeoutShort",
    "reasonNetworkErrorShort",
    "reasonCredentialLookupFailedShort",
    "reasonInvalidResponseShort",
    "reasonNoQuotaDataShort",
  ];
  for (const locale of SUPPORTED_LOCALES) {
    for (const key of keys) expect(CATALOGS[locale][key]).toBeTruthy();
    // The stale marking carries its age placeholder in every locale.
    expect(CATALOGS[locale].staleNote).toContain("{age}");
  }
});
