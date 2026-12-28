import type { LoaderFunctionArgs } from "react-router";
import { gunzipSync } from "node:zlib";

import { feedCsv } from "../lib/feed/feed";
import { feedByToken } from "../lib/feed/feed.server";

// Public ChatGPT product feed: /feed/<token>.jsonl, or /feed/<token>.csv for
// spreadsheets.
// The long random token is the only access control, as with other product
// feed URLs. Merchants can replace it from the Feed page at any time.
export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const raw = params.token ?? "";
  const csv = raw.endsWith(".csv");
  const token = raw.replace(/\.(jsonl|csv)$/, "");
  const feed = await feedByToken(token);
  if (!feed) return new Response("Not found", { status: 404 });

  if (csv) {
    return new Response(feedCsv(gunzipSync(feed.data).toString("utf8")), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="products.csv"',
        "Last-Modified": feed.generatedAt.toUTCString(),
        "Cache-Control": "private, max-age=600",
        "X-Robots-Tag": "noindex",
      },
    });
  }

  const headers = new Headers({
    "Content-Type": "application/jsonl; charset=utf-8",
    "Content-Disposition": 'inline; filename="products.jsonl"',
    "Last-Modified": feed.generatedAt.toUTCString(),
    "Cache-Control": "private, max-age=600",
    "X-Robots-Tag": "noindex",
    Vary: "Accept-Encoding",
  });
  const since = request.headers.get("If-Modified-Since");
  if (
    since &&
    new Date(since).getTime() >=
      Math.floor(feed.generatedAt.getTime() / 1000) * 1000
  ) {
    return new Response(null, { status: 304, headers });
  }
  // Stored gzipped: send as-is to clients that accept gzip.
  if ((request.headers.get("Accept-Encoding") ?? "").includes("gzip")) {
    headers.set("Content-Encoding", "gzip");
    return new Response(new Uint8Array(feed.data), { headers });
  }
  return new Response(new Uint8Array(gunzipSync(feed.data)), { headers });
};
