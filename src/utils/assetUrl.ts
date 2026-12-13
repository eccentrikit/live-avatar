/**
 * Resolves a public static asset path relative to the active app base URL and document location
 * so nested subpath deployments (e.g. GitHub Pages `/repo-name/`) and query params load cleanly.
 */
export function resolveAppAssetUrl(
  relativePath: string,
  baseUrl?: string,
  pageHref?: string
): string {
  const clean = relativePath.replace(/^\/+/, '');
  const metaBase =
    typeof import.meta !== 'undefined'
      ? (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL
      : undefined;
  const rawBase = baseUrl ?? metaBase ?? './';
  const base = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  const href =
    pageHref ?? (typeof window !== 'undefined' ? window.location.href : undefined);

  if (href) {
    try {
      const baseResolved = new URL(base, href);
      return new URL(clean, baseResolved).href;
    } catch {
      // Fall back to string concatenation
    }
  }

  return `${base}${clean}`;
}
