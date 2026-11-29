/**
 * Internationalization for the OpenAI Use plugin.
 *
 * Locales: complete English, Spanish, and French catalogs with English keys
 * and structure. To add a locale: extend {@link Locale}, add a catalog with
 * the same keys (type-checked), and list it in {@link SUPPORTED_LOCALES}.
 *
 * Locale selection:
 * - `options.locale` accepts a BCP 47 tag or base code, plus `auto`/unset.
 *   An explicit supported locale always wins. An explicit but unsupported
 *   locale falls through to the same detection as `auto` (host launch
 *   locale, then Intl runtime, then English).
 * - `auto`/unset detects from the host launch locale: `LC_ALL` overrides
 *   `LC_MESSAGES`, which overrides `LANG`; when none is set, the Intl
 *   runtime locale is used. An unsupported effective host language falls to
 *   English. No guessing from prompt contents.
 * - OpenCode 2.4.2's TUI SDK exposes no UI locale (tui/context.d.ts) and the
 *   public CLI settings have no language option, so detection relies on the
 *   process environment and Intl runtime; Desktop/Web hosts are not covered.
 *
 * Underscore and env-encoding variants are normalized (`fr_FR.UTF-8` ->
 * `fr-fr`, `es_MX` -> `es-mx`). `C`/`POSIX` are treated as absent.
 */

/** Locales with a complete catalog. */
export type Locale = "en" | "es" | "fr";

/** Locales accepted by {@link resolveLocale}. */
export const SUPPORTED_LOCALES: readonly Locale[] = ["en", "es", "fr"];

/** English is the structural reference and the final fallback. */
const en = {
  // General
  title: "OpenAI usage",
  sidebarTitle: "Usage",
  detailsTitle: "OpenAI usage details",
  updatedAt: "Updated {time}",
  command: "/openai-use",
  commandDescription: "Show OpenAI usage: local stats and optional Codex quota",
  // Local OpenCode-recorded section
  localHeading: "Local OpenAI usage · last 30 days",
  localScopeNote:
    "Recorded by the connected OpenCode server; may include multiple credentials. Estimates, not official billing.",
  tokenInput: "Input",
  tokenOutput: "Output",
  tokenReasoning: "Reasoning",
  tokenCacheRead: "Cache read",
  tokenCacheWrite: "Cache write",
  costEstimate: "Estimated cost",
  noLocalData: "No recorded OpenAI usage in the last 30 days.",
  // Codex section (local, separately signed-in CLI account)
  codexHeading: "Local Codex account",
  codexNote:
    "Signed in separately in the local Codex CLI; it may differ from this OpenCode connection.",
  remaining: "{pct}% remaining",
  used: "{pct}% used",
  unknown: "unknown",
  resetNow: "any moment",
  resetUnavailable: "Reset time unavailable",
  resetPassed: "Reported reset passed",
  resetsIn: "resets in {duration}",
  resetsAt: "resets at {time}",
  windowLabel: "{label}",
  warningLow: "Low remaining: {label} has {pct}% left.",
  noQuotaData: "No quota data reported by the Codex account.",
  reasonDisabled: "Codex quota is disabled. Enable it with the plugin option codexQuota: true.",
  reasonExecutableUnavailable: "The Codex CLI was not found on PATH.",
  reasonNotChatgpt: "The local Codex CLI is not signed in with a ChatGPT account.",
  reasonFailed: "The Codex quota read failed; any previous snapshot was cleared.",
  quotaUnavailable: "No quota data available.",
  // Errors
  errorStats: "Couldn't read local usage from OpenCode.",
  // Official dashboards (links, never fetched by the plugin)
  dashboardsHeading: "Official dashboards",
  dashboardModern: "ChatGPT usage (modern sign-in): https://chatgpt.com/settings/usage",
  dashboardCodex: "Codex usage: https://chatgpt.com/codex/settings/usage",
  dashboardApi: "API usage and billing: https://platform.openai.com/usage",
  // Compact one-line summary
  compactQuota: "{label}: {pct}% left · {reset}",
  compactQuotaNoReset: "{label}: {pct}% left",
  compactLocal: "{cost} est. · {input} in / {output} out",
  compactNone: "No OpenAI usage data",
  // Duration units (never a calendar month: durations come from minute
  // windows and countdowns, so only day/hour/minute/second units exist)
  unitDay: "d",
  unitHour: "h",
  unitMinute: "min",
  unitSecond: "s",
} as const;

/** All catalog keys, taken from the English reference. */
export type CatalogKey = keyof typeof en;

/** Normalize a locale tag: lowercase, underscore to hyphen, strip encoding
 * suffixes (`.UTF-8`, `@...`, `;...`), treat `C`/`POSIX` as absent. */
export function normalizeTag(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase().replace(/_/g, "-");
  const tag = s.split(/[.@;,\s]/)[0];
  if (!tag || tag === "c" || tag === "posix") return null;
  return tag;
}

/** Match a normalized tag to a supported locale (exact or base language). */
export function matchTag(tag: string | null): Locale | null {
  if (!tag) return null;
  if ((SUPPORTED_LOCALES as readonly string[]).includes(tag)) return tag as Locale;
  const base = tag.split("-")[0];
  if ((SUPPORTED_LOCALES as readonly string[]).includes(base)) return base as Locale;
  return null;
}

/**
 * Resolve the effective locale.
 *
 * Priority: explicit SUPPORTED `option` (BCP 47/base code) > host launch
 * locale > Intl runtime locale > English. An explicit but unsupported
 * option behaves like `auto`: it falls through to host detection instead
 * of dead-ending at English.
 *
 * Host launch locale: the first SET variable in `LC_ALL` > `LC_MESSAGES` >
 * `LANG` order is the effective host language (LC_ALL overrides lower
 * categories; `C`/`POSIX` count as unset). An unsupported effective host
 * language falls to English immediately: lower-priority variables are not
 * consulted and nothing is inferred from prompt contents.
 */
export function resolveLocale(
  option: unknown,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): Locale {
  const opt = typeof option === "string" ? option.trim() : "";
  if (opt !== "" && opt.toLowerCase() !== "auto") {
    const explicit = matchTag(normalizeTag(opt));
    if (explicit) return explicit;
    // Explicit but unsupported: fall through to auto detection below.
  }
  for (const key of ["LC_ALL", "LC_MESSAGES", "LANG"] as const) {
    const tag = normalizeTag(env[key]);
    if (tag === null) continue; // unset or C/POSIX: treat as absent
    return matchTag(tag) ?? "en";
  }
  if (typeof Intl !== "undefined") {
    try {
      const runtime = Intl.DateTimeFormat().resolvedOptions().locale;
      const matched = matchTag(normalizeTag(runtime));
      if (matched) return matched;
    } catch {
      // Intl unavailable: fall through to English.
    }
  }
  return "en";
}

const es: Record<CatalogKey, string> = {
  title: "Uso de OpenAI",
  sidebarTitle: "Uso",
  detailsTitle: "Detalles del uso de OpenAI",
  updatedAt: "Actualizado {time}",
  command: "/openai-use",
  commandDescription: "Mostrar el uso de OpenAI: estadísticas locales y cuota opcional de Codex",
  localHeading: "Uso local de OpenAI · últimos 30 días",
  localScopeNote:
    "Registrado por el servidor de OpenCode conectado; puede incluir varias credenciales. Estimaciones, no facturación oficial.",
  tokenInput: "Entrada",
  tokenOutput: "Salida",
  tokenReasoning: "Razonamiento",
  tokenCacheRead: "Lectura de caché",
  tokenCacheWrite: "Escritura de caché",
  costEstimate: "Coste estimado",
  noLocalData: "Sin uso de OpenAI registrado en los últimos 30 días.",
  codexHeading: "Cuenta local de Codex",
  codexNote:
    "Iniciada por separado en el Codex CLI local; puede diferir de esta conexión de OpenCode.",
  remaining: "{pct}% restante",
  used: "{pct}% usado",
  unknown: "desconocido",
  resetNow: "en cualquier momento",
  resetUnavailable: "Hora de reinicio no disponible",
  resetPassed: "El reinicio informado ya pasó",
  resetsIn: "se reinicia en {duration}",
  resetsAt: "se reinicia a las {time}",
  windowLabel: "{label}",
  warningLow: "Restante bajo: {label} tiene {pct}% restante.",
  noQuotaData: "La cuenta de Codex no informa de datos de cuota.",
  reasonDisabled: "La cuota de Codex está desactivada. Actívala con la opción del plugin codexQuota: true.",
  reasonExecutableUnavailable: "No se encontró el Codex CLI en PATH.",
  reasonNotChatgpt: "El Codex CLI local no ha iniciado sesión con una cuenta de ChatGPT.",
  reasonFailed: "La lectura de la cuota de Codex falló; se descartó cualquier instantánea anterior.",
  quotaUnavailable: "No hay datos de cuota disponibles.",
  errorStats: "No se pudo leer el uso local desde OpenCode.",
  dashboardsHeading: "Paneles oficiales",
  dashboardModern: "Uso de ChatGPT (inicio de sesión moderno): https://chatgpt.com/settings/usage",
  dashboardCodex: "Uso de Codex: https://chatgpt.com/codex/settings/usage",
  dashboardApi: "Uso y facturación de la API: https://platform.openai.com/usage",
  compactQuota: "{label}: {pct}% restante · {reset}",
  compactQuotaNoReset: "{label}: {pct}% restante",
  compactLocal: "{cost} est. · {input} ent. / {output} sal.",
  compactNone: "Sin datos de uso de OpenAI",
  unitDay: "d",
  unitHour: "h",
  unitMinute: "min",
  unitSecond: "s",
};

const fr: Record<CatalogKey, string> = {
  title: "Utilisation d'OpenAI",
  sidebarTitle: "Utilisation",
  detailsTitle: "Détails de l'utilisation d'OpenAI",
  updatedAt: "Actualisé {time}",
  command: "/openai-use",
  commandDescription: "Afficher l'utilisation d'OpenAI : statistiques locales et quota Codex optionnel",
  localHeading: "Utilisation locale d'OpenAI · 30 derniers jours",
  localScopeNote:
    "Enregistrée par le serveur OpenCode connecté ; peut inclure plusieurs identifiants. Estimations, pas une facturation officielle.",
  tokenInput: "Entrée",
  tokenOutput: "Sortie",
  tokenReasoning: "Raisonnement",
  tokenCacheRead: "Lecture du cache",
  tokenCacheWrite: "Écriture du cache",
  costEstimate: "Coût estimé",
  noLocalData: "Aucune utilisation d'OpenAI enregistrée au cours des 30 derniers jours.",
  codexHeading: "Compte Codex local",
  codexNote:
    "Connecté séparément dans le Codex CLI local ; peut différer de cette connexion OpenCode.",
  remaining: "{pct}% restant",
  used: "{pct}% utilisé",
  unknown: "inconnu",
  resetNow: "à tout moment",
  resetUnavailable: "Heure de réinitialisation indisponible",
  resetPassed: "Réinitialisation indiquée dépassée",
  resetsIn: "réinitialisation dans {duration}",
  resetsAt: "réinitialisation à {time}",
  windowLabel: "{label}",
  warningLow: "Reste faible : {label} a {pct}% restant.",
  noQuotaData: "Le compte Codex ne renvoie aucune donnée de quota.",
  reasonDisabled: "Le quota Codex est désactivé. Activez-le avec l'option du plugin codexQuota : true.",
  reasonExecutableUnavailable: "Le Codex CLI n'a pas été trouvé dans PATH.",
  reasonNotChatgpt: "Le Codex CLI local n'est pas connecté avec un compte ChatGPT.",
  reasonFailed: "La lecture du quota Codex a échoué ; toute instantanée précédente a été effacée.",
  quotaUnavailable: "Aucune donnée de quota disponible.",
  errorStats: "Impossible de lire l'utilisation locale depuis OpenCode.",
  dashboardsHeading: "Tableaux de bord officiels",
  dashboardModern: "Utilisation de ChatGPT (connexion moderne) : https://chatgpt.com/settings/usage",
  dashboardCodex: "Utilisation de Codex : https://chatgpt.com/codex/settings/usage",
  dashboardApi: "Utilisation et facturation de l'API : https://platform.openai.com/usage",
  compactQuota: "{label} : {pct}% restant · {reset}",
  compactQuotaNoReset: "{label} : {pct}% restant",
  compactLocal: "{cost} est. · {input} ent. / {output} sort.",
  compactNone: "Aucune donnée d'utilisation OpenAI",
  unitDay: "j",
  unitHour: "h",
  unitMinute: "min",
  unitSecond: "s",
};

/** Complete catalogs, keyed by locale. */
export const CATALOGS: Record<Locale, Record<CatalogKey, string>> = {
  en: { ...en },
  es,
  fr,
};

/** Template variables for {@link Localizer.tf}. */
export type TemplateVars = Record<string, string | number>;

/** Localized strings and Intl formatters for one locale. */
export interface Localizer {
  /** Resolved locale code. */
  readonly locale: Locale;
  /** BCP 47 tag used for Intl formatters. */
  readonly tag: string;
  /** Translate a key. */
  t(key: CatalogKey): string;
  /** Translate a key, substituting `{name}` placeholders. */
  tf(key: CatalogKey, vars?: TemplateVars): string;
  /** Format an integer/decimal number in the locale. */
  formatNumber(value: number): string;
  /** Format a USD amount (estimate) in the locale. */
  formatUSD(value: number): string;
  /** Format a token count compactly in the locale. */
  formatTokens(value: number): string;
  /** Format a duration as at most two leading units (e.g. "3d 8h").
   * Durations never use calendar months. */
  formatDuration(ms: number): string;
  /** Format a reset countdown from Unix seconds ("resets in 1h 42min"). */
  formatCountdown(resetsAtSec: number, nowMs?: number): string;
  /** Format an absolute date-time from Unix seconds in the locale. */
  formatDateTime(unixSec: number): string;
}

/** Create the localizer (strings + Intl formatters) for a locale. */
export function createLocalizer(locale: Locale): Localizer {
  const catalog: Record<CatalogKey, string> = CATALOGS[locale] ?? CATALOGS.en;
  const tag = locale;

  const t = (key: CatalogKey): string => catalog[key] ?? CATALOGS.en[key] ?? String(key);

  const tf = (key: CatalogKey, vars?: TemplateVars): string =>
    t(key).replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) =>
      vars && name in vars ? String(vars[name]) : match,
    );

  const guard = (value: number): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

  const numberFormat = new Intl.NumberFormat(tag);
  const usdFormat = new Intl.NumberFormat(tag, { style: "currency", currency: "USD" });
  const tokenFormat = new Intl.NumberFormat(tag, { notation: "compact", maximumFractionDigits: 1 });

  const formatNumber = (value: number): string => {
    const v = guard(value);
    return v === null ? t("unknown") : numberFormat.format(v);
  };
  const formatUSD = (value: number): string => {
    const v = guard(value);
    return v === null ? t("unknown") : usdFormat.format(v);
  };
  const formatTokens = (value: number): string => {
    const v = guard(value);
    return v === null ? t("unknown") : tokenFormat.format(v);
  };
  const formatDuration = (ms: number): string => {
    const v = guard(ms);
    if (v === null || v < 0) return t("unknown");
    let totalSec = Math.round(v / 1000);
    if (totalSec === 0) return `0${t("unitSecond")}`;
    const days = Math.floor(totalSec / 86400);
    totalSec -= days * 86400;
    const hours = Math.floor(totalSec / 3600);
    totalSec -= hours * 3600;
    const minutes = Math.floor(totalSec / 60);
    const seconds = totalSec - minutes * 60;
    const parts: string[] = [];
    if (days > 0) parts.push(`${numberFormat.format(days)}${t("unitDay")}`);
    if (hours > 0) parts.push(`${numberFormat.format(hours)}${t("unitHour")}`);
    if (minutes > 0) parts.push(`${numberFormat.format(minutes)}${t("unitMinute")}`);
    if (seconds > 0 && parts.length === 0) parts.push(`${numberFormat.format(seconds)}${t("unitSecond")}`);
    return parts.slice(0, 2).join(" ");
  };
  const formatCountdown = (resetsAtSec: number, nowMs?: number): string => {
    const v = guard(resetsAtSec);
    if (v === null) return t("unknown");
    const now = typeof nowMs === "number" && Number.isFinite(nowMs) ? nowMs : Date.now();
    const diffMs = v * 1000 - now;
    if (diffMs <= 0) return t("resetNow");
    return tf("resetsIn", { duration: formatDuration(diffMs) });
  };
  const formatDateTime = (unixSec: number): string => {
    const v = guard(unixSec);
    if (v === null) return t("unknown");
    try {
      return new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(v * 1000),
      );
    } catch {
      return t("unknown");
    }
  };

  return {
    locale,
    tag,
    t,
    tf,
    formatNumber,
    formatUSD,
    formatTokens,
    formatDuration,
    formatCountdown,
    formatDateTime,
  };
}

