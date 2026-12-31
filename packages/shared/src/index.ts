export * from "./enums.js";
export * from "./presets.js";
export * from "./schemas.js";

/**
 * Normalizes a URL or raw domain pattern (e.g. "https://www.YouTube.com/watch?v=1") down to a clean lowercase hostname (e.g. "youtube.com").
 */
export function normalizeDomain(input: string): string {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return "";
  try {
    const withProtocol =
      trimmed.startsWith("http://") || trimmed.startsWith("https://")
        ? trimmed
        : `https://${trimmed}`;
    const parsed = new URL(withProtocol);
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return trimmed
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .split("/")[0] ?? trimmed;
  }
}

/**
 * Checks if `hostname` matches `ruleDomain` (exact match or subdomain match).
 */
export function domainMatches(hostname: string, ruleDomain: string): boolean {
  const cleanHost = normalizeDomain(hostname);
  const cleanRule = normalizeDomain(ruleDomain);
  if (!cleanHost || !cleanRule) return false;
  return cleanHost === cleanRule || cleanHost.endsWith(`.${cleanRule}`);
}
