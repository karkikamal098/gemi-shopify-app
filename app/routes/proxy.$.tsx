import type { LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

// App proxy: https://<store>/apps/gemi/* is forwarded here by Shopify, with a
// signature that authenticate.public.appProxy verifies.
// Today it serves one file: the IndexNow key at /apps/gemi/indexnow/<key>.txt,
// which search engines fetch to confirm Gemi may submit URLs for this store.
export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  await authenticate.public.appProxy(request);
  const shop = new URL(request.url).searchParams.get("shop");
  const path = params["*"] ?? "";

  const match = path.match(/^indexnow\/([a-f0-9]{8,128})\.txt$/);
  if (shop && match) {
    const row = await db.shop.findUnique({
      where: { shop },
      select: { indexNowKey: true },
    });
    if (row?.indexNowKey && row.indexNowKey === match[1]) {
      return new Response(row.indexNowKey, {
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      });
    }
  }
  return new Response("Not found", {
    status: 404,
    headers: { "Content-Type": "text/plain" },
  });
};
