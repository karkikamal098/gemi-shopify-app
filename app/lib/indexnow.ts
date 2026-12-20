// Pure IndexNow helpers (no network, no database).

export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
// Must match [app_proxy] prefix/subpath in shopify.app.toml.
export const APP_PROXY_PATH = "/apps/gemi";
export const MAX_URLS_PER_REQUEST = 10_000; // IndexNow limit

/** Public address of the store's key file (served by the app proxy route). */
export function indexNowKeyUrl(host: string, key: string): string {
  return `https://${host}${APP_PROXY_PATH}/indexnow/${key}.txt`;
}

/** Group URLs by host: IndexNow takes one host per request. */
export function groupByHost(urls: string[]): Map<string, string[]> {
  const byHost = new Map<string, string[]>();
  for (const raw of urls) {
    try {
      const { host } = new URL(raw);
      byHost.set(host, [...(byHost.get(host) ?? []), raw]);
    } catch {
      // not a valid URL: skip it
    }
  }
  return byHost;
}
