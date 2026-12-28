import { reactRouter } from "@react-router/dev/vite";
import { defineConfig, type UserConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The app's public URL (Shopify auth, redirects, billing return URLs and
// webhooks are all built from it). In dev the Shopify CLI can hand the server
// the toml's placeholder application_url (https://shopify.dev/apps/default-app-home)
// instead of the tunnel, which sends every redirect to shopify.dev. So: take
// the first real URL from SHOPIFY_APP_URL, HOST and APP_URL, and in dev fall
// back to the tunnel URL in the CLI's own dev state file.
const isPlaceholder = (url?: string) =>
  !url || /^https?:\/\/shopify\.dev\//i.test(url);

function devTunnelUrl(): string | undefined {
  try {
    const dir = join(process.cwd(), ".shopify", "dev");
    for (const file of readdirSync(dir)) {
      if (!/^app-dev-.*\.json$/.test(file)) continue;
      const state = JSON.parse(readFileSync(join(dir, file), "utf8")) as {
        details?: { appUrl?: string };
      };
      if (state.details?.appUrl && !isPlaceholder(state.details.appUrl))
        return state.details.appUrl;
    }
  } catch {
    // no CLI state (production build, or not started by the CLI)
  }
  return undefined;
}

console.log(
  `[gemi] URLs from the CLI: SHOPIFY_APP_URL=${process.env.SHOPIFY_APP_URL || "-"} HOST=${process.env.HOST || "-"} APP_URL=${process.env.APP_URL || "-"}`,
);
const appUrl =
  [process.env.SHOPIFY_APP_URL, process.env.HOST, process.env.APP_URL].find(
    (url) => !isPlaceholder(url),
  ) ?? devTunnelUrl();
if (appUrl) process.env.SHOPIFY_APP_URL = appUrl.replace(/\/+$/, "");
delete process.env.HOST;
console.log(`[gemi] App URL: ${process.env.SHOPIFY_APP_URL || "(not set)"}`);

const host = new URL(process.env.SHOPIFY_APP_URL || "http://localhost")
  .hostname;

let hmrConfig;
if (host === "localhost") {
  hmrConfig = {
    protocol: "ws",
    host: "localhost",
    port: 64999,
    clientPort: 64999,
  };
} else {
  hmrConfig = {
    protocol: "wss",
    host: host,
    port: parseInt(process.env.FRONTEND_PORT!) || 8002,
    clientPort: 443,
  };
}

export default defineConfig({
  server: {
    allowedHosts: [host],
    cors: {
      preflightContinue: true,
    },
    port: Number(process.env.PORT || 3000),
    hmr: hmrConfig,
    fs: {
      // See https://vitejs.dev/config/server-options.html#server-fs-allow for more information
      allow: ["app", "node_modules"],
    },
  },
  plugins: [reactRouter(), tsconfigPaths()],
  build: {
    assetsInlineLimit: 0,
  },
  optimizeDeps: {
    include: ["@shopify/app-bridge-react"],
  },
}) satisfies UserConfig;
