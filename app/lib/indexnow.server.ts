import { randomBytes } from "node:crypto";

import db from "../db.server";
import { addCatalogJob, jobId, redisConnection } from "./queue.server";
import {
  INDEXNOW_ENDPOINT,
  MAX_URLS_PER_REQUEST,
  groupByHost,
  indexNowKeyUrl,
} from "./indexnow";

// IndexNow tells Bing, Yandex, Seznam, Naver and other participating engines
// that a URL changed. Bing's index feeds ChatGPT search and Copilot.
// Gemi submits only URLs whose content actually changed (checklist item 42),
// batched per store every few minutes.

const FLUSH_DELAY_MS = 5 * 60_000;

/** The store's IndexNow key, created on first use. */
export async function getOrCreateIndexNowKey(shop: string): Promise<string> {
  const row = await db.shop.findUnique({
    where: { shop },
    select: { indexNowKey: true },
  });
  if (row?.indexNowKey) return row.indexNowKey;
  const key = randomBytes(16).toString("hex"); // 32 chars, within IndexNow's 8–128
  await db.shop.updateMany({
    where: { shop, indexNowKey: null },
    data: { indexNowKey: key },
  });
  const saved = await db.shop.findUnique({
    where: { shop },
    select: { indexNowKey: true },
  });
  return saved?.indexNowKey ?? key;
}

const pendingKey = (shop: string) => `gemi:indexnow:${shop}`;

/** Remember a changed URL; one flush per store runs a few minutes later. */
export async function queueIndexNowUrl(
  shop: string,
  url: string | null | undefined,
) {
  if (!url) return;
  await redisConnection().sadd(pendingKey(shop), url);
  await addCatalogJob(
    "indexNowFlush",
    { shop },
    {
      jobId: jobId("inx", shop),
      delay: FLUSH_DELAY_MS,
      removeOnComplete: true,
      removeOnFail: true,
    },
  );
}

/** Worker job: submit everything waiting for this store. */
export async function flushIndexNow(shop: string) {
  const redis = redisConnection();
  const urls = await redis.spop(pendingKey(shop), MAX_URLS_PER_REQUEST);
  if (!urls.length) return { submitted: 0 };

  // A password-protected store has nothing public to index.
  const check = await db.storeCheck.findUnique({
    where: { shop },
    select: { passwordProtected: true },
  });
  if (check?.passwordProtected) return { submitted: 0, skipped: "password" };

  const key = await getOrCreateIndexNowKey(shop);
  let submitted = 0;
  let lastStatus = 0;

  for (const [host, list] of groupByHost(urls)) {
    const response = await fetch(INDEXNOW_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        host,
        key,
        keyLocation: indexNowKeyUrl(host, key),
        urlList: list,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    lastStatus = response.status;
    if (response.status === 200 || response.status === 202) {
      submitted += list.length;
    } else if (response.status === 429) {
      // Too many requests: put the URLs back and let the job retry later.
      await redis.sadd(pendingKey(shop), ...list);
      throw new Error("IndexNow rate limited (429)");
    }
    // 403 (key not found, e.g. the merchant renamed the app proxy path),
    // 400 or 422: retrying won't help. The status is shown on the Home page.
  }

  await db.shop.updateMany({
    where: { shop },
    data: {
      indexNowLastSubmitAt: new Date(),
      indexNowLastStatus: lastStatus,
      indexNowSubmitted: { increment: submitted },
    },
  });

  // More than one request's worth was waiting: go again soon.
  if ((await redis.scard(pendingKey(shop))) > 0) {
    await addCatalogJob(
      "indexNowFlush",
      { shop },
      { jobId: jobId("inx", shop, String(Date.now())), delay: 60_000 },
    );
  }
  return { submitted, lastStatus };
}

/** Remove a store's pending URLs (uninstall or data deletion). */
export async function clearIndexNowQueue(shop: string) {
  await redisConnection().del(pendingKey(shop));
}
