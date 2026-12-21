import type { LoaderFunctionArgs } from "react-router";
import { gunzipSync } from "node:zlib";

import { feedByToken } from "../lib/feed/feed.server";

// Public ChatGPT product feed: /feed/<token>.jsonl
// The long random token is the only access control, as with other product
// feed URLs. Merchants can replace it from the Feed page at any time.
export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const token = (params.token ?? "").replace(/\.jsonl$/, "");
  const feed = await feedByToken(token);
  if (!feed) return new Response("Not found", { status: 404 });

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
