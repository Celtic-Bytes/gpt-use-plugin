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
  sidebarTitle: "ChatGPT quota",
  detailsTitle: "OpenAI usage details",
  updatedAt: "Updated {time}",
  command: "/openai-use",
  commandDescription: "Show OpenAI usage: local stats and optional ChatGPT quota",
  // Local OpenCode-recorded section
  localHeading: "Local OpenAI usage · last 30 days",
  localScopeNote:
    "Recorded by the connected OpenCode server; may include multiple credentials. Estimates, not official billing, and not a remaining quota.",
  tokenInput: "Input",
  tokenOutput: "Output",
  tokenReasoning: "Reasoning",
  tokenCacheRead: "Cache read",
  tokenCacheWrite: "Cache write",
  costEstimate: "Estimated cost",
  noLocalData: "No recorded OpenAI usage in the last 30 days.",
  localLoading: "Reading local usage from OpenCode…",
  // ChatGPT quota section (the OpenCode-stored ChatGPT login)
  codexHeading: "ChatGPT account",
  codexNote: "Live quota of the ChatGPT login stored in OpenCode (Codex sign-in method).",
  remaining: "{pct}% remaining",
  used: "{pct}% used",
  unknown: "unknown",
  resetNow: "any moment",
  resetUnavailable: "Reset time unavailable",
  /** Concise inline variant for the sidebar metadata line (no absolute
   * time). The compact line omits a missing reset entirely instead. */
  resetUnavailableShort: "reset time unavailable",
  resetPassed: "Reported reset passed",
  /** Concise inline variant for the sidebar metadata line and the compact
   * summary (no absolute time). */
  resetPassedShort: "reported reset passed",
  resetsIn: "resets in {duration}",
  noQuotaData: "The ChatGPT account reported no quota windows.",
  /** Stale marking with age, shown wherever retained (stale) data renders —
   * the data is never presented as fresh. */
  staleNote: "Stale · last read {age} ago",
  reasonDisabled:
    "ChatGPT quota reads are disabled. Remove the codexQuota option from your plugin settings to enable them again.",
  reasonNoCompatibleCredential:
    "No compatible ChatGPT login found. In /connect, sign in to OpenAI with a Codex method (browser or headless) using the ChatGPT account you want to track.",
  reasonAuthFailed:
    "The ChatGPT login token was rejected or has expired. Send a message with an OpenAI model so OpenCode can renew it, or reconnect in /connect.",
  reasonAccessDenied: "Access to the quota endpoint was denied (HTTP 403).",
  reasonRateLimited: "The quota endpoint is rate-limiting requests (HTTP 429).",
  reasonHttpError: "The quota endpoint returned an unexpected HTTP error.",
  reasonTimeout: "The quota request timed out.",
  reasonNetworkError: "Network error while reading the quota.",
  reasonInvalidResponse: "The quota endpoint returned an unrecognized response.",
  // Full texts for the remaining failure reasons (details dialog). Factual
  // only: no invented cause, no raw errors, no false certainty about a 401.
  reasonNoOpenaiLogin:
    "No ChatGPT login is stored in OpenCode. In /connect, sign in to OpenAI with a Codex method (browser or device code) using the ChatGPT account you want to track.",
  reasonApiKeyOnly:
    "The stored OpenAI credential is an API key; the ChatGPT quota needs a Codex sign-in. In /connect, sign in to OpenAI with a Codex method (browser or device code).",
  reasonIncompatibleOauth:
    "The stored ChatGPT sign-in cannot be used for the quota. In /connect, sign in to OpenAI again with a Codex method (browser or device code) for the ChatGPT account you want to track.",
  reasonCredentialLookupFailed:
    "Couldn't read the stored ChatGPT login from OpenCode. Try again, or reconnect in /connect → OpenAI.",
  reasonServerError: "The quota endpoint reported a server error (HTTP 5xx).",
  reasonMalformedPayload: "The quota endpoint returned a payload the plugin does not recognize.",
  // Specific short states for the sidebar/compact lines, replacing the
  // single generic "quota unavailable" line: the credential states carry
  // DISTINCT plain labels, each with the /connect → OpenAI → Codex
  // guidance; every other state gets its own concise reason. Visible labels
  // avoid jargon (no "endpoint").
  stateLoading: "Reading ChatGPT quota…",
  stateDisabledShort: "ChatGPT quota disabled",
  reasonNoOpenaiLoginShort: "No ChatGPT login: /connect → OpenAI → Codex",
  reasonApiKeyOnlyShort: "API key only stored: /connect → OpenAI → Codex",
  reasonIncompatibleOauthShort: "ChatGPT login unusable: /connect → OpenAI → Codex",
  reasonSignInShort: "Sign in with ChatGPT: /connect → OpenAI → Codex",
  reasonAuthFailedShort: "ChatGPT login rejected or expired",
  reasonAccessDeniedShort: "Quota access denied",
  reasonRateLimitedShort: "Quota rate-limited",
  reasonServerErrorShort: "Quota server error",
  reasonHttpErrorShort: "Unexpected quota error",
  reasonTimeoutShort: "Quota read timed out",
  reasonNetworkErrorShort: "Network error reading the quota",
  reasonCredentialLookupFailedShort: "Stored ChatGPT login unavailable",
  reasonInvalidResponseShort: "Unrecognized quota response",
  reasonNoQuotaDataShort: "No usable quota data",
  quotaUnavailable: "Quota unavailable",
  // Errors
  errorStats: "Couldn't read local usage from OpenCode.",
  // Official dashboards (links, never fetched by the plugin). The label
  // prefix keeps its trailing punctuation; the dialog joins it with the
  // unchanged URL.
  dashboardsHeading: "Official dashboards",
  dashboardModern: "ChatGPT usage (modern sign-in): ",
  dashboardModernUrl: "https://chatgpt.com/settings/usage",
  dashboardCodex: "Codex usage: ",
  dashboardCodexUrl: "https://chatgpt.com/codex/settings/usage",
  dashboardApi: "API usage and billing: ",
  dashboardApiUrl: "https://platform.openai.com/usage",
  // Compact one-line summary (quota only; local stats are never
  // substituted). Per reported window, in adapter order: the localized
  // label prefix (with its colon) and the bare remaining percentage; the
  // renderer adds the parenthesized reset (a direct countdown or the
  // localized past-reset indicator) and separates the windows with a
  // single space. The line carries no command hint.
  compactLabelPrefix: "{label}: ",
  compactPct: "{pct}%",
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
  sidebarTitle: "Cuota de ChatGPT",
  detailsTitle: "Detalles del uso de OpenAI",
  updatedAt: "Actualizado {time}",
  command: "/openai-use",
  commandDescription: "Mostrar el uso de OpenAI: estadísticas locales y cuota opcional de ChatGPT",
  localHeading: "Uso local de OpenAI · últimos 30 días",
  localScopeNote:
    "Registrado por el servidor de OpenCode conectado; puede incluir varias credenciales. Estimaciones, no facturación oficial y no la cuota restante.",
  tokenInput: "Entrada",
  tokenOutput: "Salida",
  tokenReasoning: "Razonamiento",
  tokenCacheRead: "Lectura de caché",
  tokenCacheWrite: "Escritura de caché",
  costEstimate: "Coste estimado",
  noLocalData: "Sin uso de OpenAI registrado en los últimos 30 días.",
  localLoading: "Leyendo el uso local de OpenCode…",
  codexHeading: "Cuenta de ChatGPT",
  codexNote:
    "Cuota en directo del inicio de sesión de ChatGPT guardado en OpenCode (método Codex).",
  remaining: "{pct}% restante",
  used: "{pct}% usado",
  unknown: "desconocido",
  resetNow: "en cualquier momento",
  resetUnavailable: "Hora de reinicio no disponible",
  /** Variante concisa para la línea de metadatos (sin hora absoluta). El
   * resumen compacto omite por completo un reinicio no informado. */
  resetUnavailableShort: "hora de reinicio no disponible",
  resetPassed: "El reinicio informado ya pasó",
  /** Variante concisa para la línea de metadatos y el resumen compacto
   * (sin hora absoluta). */
  resetPassedShort: "reinicio informado ya pasó",
  resetsIn: "se reinicia en {duration}",
  noQuotaData: "La cuenta de ChatGPT no informa de ventanas de cuota.",
  staleNote: "Obsoleta · última lectura hace {age}",
  reasonDisabled:
    "Las lecturas de cuota de ChatGPT están desactivadas. Elimina la opción codexQuota de la configuración del plugin para volver a activarlas.",
  reasonNoCompatibleCredential:
    "No se encontró un inicio de sesión de ChatGPT compatible. En /connect, inicia sesión en OpenAI con un método Codex (navegador o headless) usando la cuenta de ChatGPT que quieres seguir.",
  reasonAuthFailed:
    "El token del inicio de sesión de ChatGPT fue rechazado o ha caducado. Envía un mensaje con un modelo de OpenAI para que OpenCode lo renueve, o vuelve a conectar en /connect.",
  reasonAccessDenied: "Se denegó el acceso al endpoint de cuota (HTTP 403).",
  reasonRateLimited: "El endpoint de cuota está limitando las peticiones (HTTP 429).",
  reasonHttpError: "El endpoint de cuota devolvió un error HTTP inesperado.",
  reasonTimeout: "La petición de cuota superó el tiempo límite.",
  reasonNetworkError: "Error de red al leer la cuota.",
  reasonInvalidResponse: "El endpoint de cuota devolvió una respuesta no reconocida.",
  reasonNoOpenaiLogin:
    "No hay ningún inicio de sesión de ChatGPT guardado en OpenCode. En /connect, inicia sesión en OpenAI con un método Codex (navegador o código de dispositivo) usando la cuenta de ChatGPT que quieres seguir.",
  reasonApiKeyOnly:
    "La credencial de OpenAI guardada es una clave de API; la cuota de ChatGPT necesita un inicio de sesión Codex. En /connect, inicia sesión en OpenAI con un método Codex (navegador o código de dispositivo).",
  reasonIncompatibleOauth:
    "El inicio de sesión de ChatGPT guardado no se puede usar para la cuota. En /connect, vuelve a iniciar sesión en OpenAI con un método Codex (navegador o código de dispositivo) para la cuenta de ChatGPT que quieres seguir.",
  reasonCredentialLookupFailed:
    "No se pudo leer el inicio de sesión de ChatGPT guardado desde OpenCode. Inténtalo de nuevo, o vuelve a conectar en /connect → OpenAI.",
  reasonServerError: "El endpoint de cuota informó de un error del servidor (HTTP 5xx).",
  reasonMalformedPayload: "El endpoint de cuota devolvió un contenido que el plugin no reconoce.",
  stateLoading: "Leyendo la cuota de ChatGPT…",
  stateDisabledShort: "Cuota de ChatGPT desactivada",
  reasonNoOpenaiLoginShort: "Sin inicio de sesión de ChatGPT: /connect → OpenAI → Codex",
  reasonApiKeyOnlyShort: "Solo hay una clave de API: /connect → OpenAI → Codex",
  reasonIncompatibleOauthShort: "Inicio de sesión no utilizable: /connect → OpenAI → Codex",
  reasonSignInShort: "Inicia sesión con ChatGPT: /connect → OpenAI → Codex",
  reasonAuthFailedShort: "Inicio de sesión de ChatGPT rechazado o caducado",
  reasonAccessDeniedShort: "Acceso a la cuota denegado",
  reasonRateLimitedShort: "Peticiones de cuota limitadas",
  reasonServerErrorShort: "Error de servidor de la cuota",
  reasonHttpErrorShort: "Error HTTP inesperado de la cuota",
  reasonTimeoutShort: "Tiempo de lectura de cuota agotado",
  reasonNetworkErrorShort: "Error de red al leer la cuota",
  reasonCredentialLookupFailedShort: "Inicio de sesión de ChatGPT guardado ilegible",
  reasonInvalidResponseShort: "Respuesta de cuota no reconocida",
  reasonNoQuotaDataShort: "Sin datos de cuota utilizables",
  quotaUnavailable: "Cuota no disponible",
  errorStats: "No se pudo leer el uso local desde OpenCode.",
  dashboardsHeading: "Paneles oficiales",
  dashboardModern: "Uso de ChatGPT (inicio de sesión moderno): ",
  dashboardModernUrl: "https://chatgpt.com/settings/usage",
  dashboardCodex: "Uso de Codex: ",
  dashboardCodexUrl: "https://chatgpt.com/codex/settings/usage",
  dashboardApi: "Uso y facturación de la API: ",
  dashboardApiUrl: "https://platform.openai.com/usage",
  compactLabelPrefix: "{label}: ",
  compactPct: "{pct}%",
  unitDay: "d",
  unitHour: "h",
  unitMinute: "min",
  unitSecond: "s",
};

const fr: Record<CatalogKey, string> = {
  title: "Utilisation d'OpenAI",
  sidebarTitle: "Quota ChatGPT",
  detailsTitle: "Détails de l'utilisation d'OpenAI",
  updatedAt: "Actualisé {time}",
  command: "/openai-use",
  commandDescription:
    "Afficher l'utilisation d'OpenAI : statistiques locales et quota ChatGPT optionnel",
  localHeading: "Utilisation locale d'OpenAI · 30 derniers jours",
  localScopeNote:
    "Enregistrée par le serveur OpenCode connecté ; peut inclure plusieurs identifiants. Estimations, pas une facturation officielle et non le quota restant.",
  tokenInput: "Entrée",
  tokenOutput: "Sortie",
  tokenReasoning: "Raisonnement",
  tokenCacheRead: "Lecture du cache",
  tokenCacheWrite: "Écriture du cache",
  costEstimate: "Coût estimé",
  noLocalData: "Aucune utilisation d'OpenAI enregistrée au cours des 30 derniers jours.",
  localLoading: "Lecture de l'utilisation locale depuis OpenCode…",
  codexHeading: "Compte ChatGPT",
  codexNote: "Quota en direct de la connexion ChatGPT stockée dans OpenCode (méthode Codex).",
  remaining: "{pct}% restant",
  used: "{pct}% utilisé",
  unknown: "inconnu",
  resetNow: "à tout moment",
  resetUnavailable: "Heure de réinitialisation indisponible",
  /** Variante concise pour la ligne de métadonnées (sans heure absolue). Le
   * résumé compact omet complètement une réinitialisation non signalée. */
  resetUnavailableShort: "heure de réinitialisation indisponible",
  resetPassed: "Réinitialisation indiquée dépassée",
  /** Variante concise pour la ligne de métadonnées et le résumé compact
   * (sans heure absolue). */
  resetPassedShort: "réinitialisation indiquée dépassée",
  resetsIn: "réinitialisation dans {duration}",
  noQuotaData: "Le compte ChatGPT ne renvoie aucune fenêtre de quota.",
  staleNote: "Obsolète · dernière lecture il y a {age}",
  reasonDisabled:
    "Les lectures de quota ChatGPT sont désactivées. Supprimez l'option codexQuota des réglages du plugin pour les activer à nouveau.",
  reasonNoCompatibleCredential:
    "Aucune connexion ChatGPT compatible trouvée. Dans /connect, connectez-vous à OpenAI avec une méthode Codex (navigateur ou headless) en utilisant le compte ChatGPT à suivre.",
  reasonAuthFailed:
    "Le jeton de connexion ChatGPT a été rejeté ou a expiré. Envoyez un message avec un modèle OpenAI pour que OpenCode le renouvelle, ou reconnectez-vous dans /connect.",
  reasonAccessDenied: "Accès au point d'entrée du quota refusé (HTTP 403).",
  reasonRateLimited: "Le point d'entrée du quota limite les requêtes (HTTP 429).",
  reasonHttpError: "Le point d'entrée du quota a renvoyé une erreur HTTP inattendue.",
  reasonTimeout: "La requête de quota a dépassé le délai.",
  reasonNetworkError: "Erreur réseau pendant la lecture du quota.",
  reasonInvalidResponse: "Le point d'entrée du quota a renvoyé une réponse non reconnue.",
  reasonNoOpenaiLogin:
    "Aucune connexion ChatGPT n'est stockée dans OpenCode. Dans /connect, connectez-vous à OpenAI avec une méthode Codex (navigateur ou code d'appareil) en utilisant le compte ChatGPT à suivre.",
  reasonApiKeyOnly:
    "L'identifiant OpenAI stocké est une clé d'API ; le quota ChatGPT nécessite une connexion Codex. Dans /connect, connectez-vous à OpenAI avec une méthode Codex (navigateur ou code d'appareil).",
  reasonIncompatibleOauth:
    "La connexion ChatGPT stockée ne peut pas être utilisée pour le quota. Dans /connect, connectez-vous à nouveau à OpenAI avec une méthode Codex (navigateur ou code d'appareil) pour le compte ChatGPT à suivre.",
  reasonCredentialLookupFailed:
    "Impossible de lire la connexion ChatGPT stockée depuis OpenCode. Réessayez, ou reconnectez-vous dans /connect → OpenAI.",
  reasonServerError: "Le point d'entrée du quota a signalé une erreur serveur (HTTP 5xx).",
  reasonMalformedPayload:
    "Le point d'entrée du quota a renvoyé un contenu que le plugin ne reconnaît pas.",
  stateLoading: "Lecture du quota ChatGPT…",
  stateDisabledShort: "Quota ChatGPT désactivé",
  reasonNoOpenaiLoginShort: "Aucune connexion ChatGPT : /connect → OpenAI → Codex",
  reasonApiKeyOnlyShort: "Clé d'API uniquement : /connect → OpenAI → Codex",
  reasonIncompatibleOauthShort: "Connexion ChatGPT inutilisable : /connect → OpenAI → Codex",
  reasonSignInShort: "Connectez-vous avec ChatGPT : /connect → OpenAI → Codex",
  reasonAuthFailedShort: "Connexion ChatGPT rejetée ou expirée",
  reasonAccessDeniedShort: "Accès au quota refusé",
  reasonRateLimitedShort: "Requêtes de quota limitées",
  reasonServerErrorShort: "Erreur serveur du quota",
  reasonHttpErrorShort: "Erreur HTTP inattendue du quota",
  reasonTimeoutShort: "Délai de lecture du quota dépassé",
  reasonNetworkErrorShort: "Erreur réseau pendant la lecture du quota",
  reasonCredentialLookupFailedShort: "Connexion ChatGPT stockée illisible",
  reasonInvalidResponseShort: "Réponse de quota non reconnue",
  reasonNoQuotaDataShort: "Aucune donnée de quota exploitable",
  quotaUnavailable: "Quota indisponible",
  errorStats: "Impossible de lire l'utilisation locale depuis OpenCode.",
  dashboardsHeading: "Tableaux de bord officiels",
  dashboardModern: "Utilisation de ChatGPT (connexion moderne) : ",
  dashboardModernUrl: "https://chatgpt.com/settings/usage",
  dashboardCodex: "Utilisation de Codex : ",
  dashboardCodexUrl: "https://chatgpt.com/codex/settings/usage",
  dashboardApi: "Utilisation et facturation de l'API : ",
  dashboardApiUrl: "https://platform.openai.com/usage",
  compactLabelPrefix: "{label} : ",
  compactPct: "{pct}%",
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

  const guard = (value: number): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null;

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
    if (seconds > 0 && parts.length === 0)
      parts.push(`${numberFormat.format(seconds)}${t("unitSecond")}`);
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
