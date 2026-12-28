// Environment for the worker. Imported first by worker/index.ts.
// `shopify app dev` gives the web app its key and tunnel URL, but the worker
// runs on its own: in development it reads .env, then fills the key from
// shopify.app.toml and the URL from the CLI's dev state. In production the
// environment is set by docker compose and nothing here changes it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();

if (existsSync(join(root, ".env"))) {
  try {
    process.loadEnvFile(join(root, ".env")); // never overrides set variables
  } catch {
    // unreadable .env: keep the environment as it is
  }
}

const isPlaceholder = (url?: string) =>
  !url || /^https?:\/\/shopify\.dev\//i.test(url);

if (isPlaceholder(process.env.SHOPIFY_APP_URL)) {
  try {
    const dir = join(root, ".shopify", "dev");
    for (const file of readdirSync(dir)) {
      if (!/^app-dev-.*\.json$/.test(file)) continue;
      const state = JSON.parse(readFileSync(join(dir, file), "utf8")) as {
        details?: { appUrl?: string };
      };
      if (!isPlaceholder(state.details?.appUrl)) {
        process.env.SHOPIFY_APP_URL = state.details!.appUrl!.replace(
          /\/+$/,
          "",
        );
        break;
      }
    }
  } catch {
    // no CLI dev state
  }
}

if (!process.env.SHOPIFY_API_KEY) {
  try {
    const toml = readFileSync(join(root, "shopify.app.toml"), "utf8");
    const id = /^client_id\s*=\s*"([^"]+)"/m.exec(toml)?.[1];
    if (id) process.env.SHOPIFY_API_KEY = id;
  } catch {
    // no toml
  }
}

if (isPlaceholder(process.env.SHOPIFY_APP_URL)) {
  // The worker only needs a URL to build links; a dummy keeps it starting.
  process.env.SHOPIFY_APP_URL = "http://localhost";
  console.warn(
    "[worker] No app URL found (start `shopify app dev` first). Using http://localhost for links.",
  );
}
console.log(`[worker] App URL: ${process.env.SHOPIFY_APP_URL}`);
