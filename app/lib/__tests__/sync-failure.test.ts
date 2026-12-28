import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  db: {
    shop: { findUnique: vi.fn() },
    session: { findFirst: vi.fn() },
    catalogSync: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    productFeed: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  graphql: vi.fn(),
  enqueueFullSync: vi.fn(),
  enqueuePollBulk: vi.fn(),
}));

vi.mock("../../db.server", () => ({ default: mocks.db }));
vi.mock("../../shopify.server", () => ({
  unauthenticated: { admin: vi.fn(async () => ({ admin: {} })) },
}));
vi.mock("../shopify-graphql.server", () => ({ shopifyGraphql: mocks.graphql }));
vi.mock("../queue.server", () => ({
  enqueueFullSync: mocks.enqueueFullSync,
  enqueuePollBulk: mocks.enqueuePollBulk,
  enqueueStoreCheck: vi.fn(),
  addCatalogJob: vi.fn(),
  jobId: (...parts: string[]) => parts.join("__"),
}));
vi.mock("../indexnow.server", () => ({ queueIndexNowUrl: vi.fn() }));

import { ensureInitialSync, startFullSync } from "../catalog/sync.server";
import { startFeedBuild } from "../feed/feed.server";

const shop = "demo.myshopify.com";
const denied = new Error("Access denied for bulkOperationRunQuery field.");
const failedRow = expect.objectContaining({
  where: { id: "sync1" },
  data: expect.objectContaining({
    status: "FAILED",
    error: expect.stringContaining("Access denied"),
    finishedAt: expect.any(Date),
  }),
});

beforeEach(() => {
  vi.resetAllMocks();
  const feed = { shop, token: "t", status: "READY", startedAt: null };
  mocks.db.shop.findUnique.mockResolvedValue({
    shop,
    plan: "Pro",
    uninstalledAt: null,
  });
  mocks.db.session.findFirst.mockResolvedValue({ id: "s" });
  mocks.db.catalogSync.findFirst.mockResolvedValue(null);
  mocks.db.catalogSync.create.mockResolvedValue({ id: "sync1" });
  mocks.db.productFeed.findUnique.mockResolvedValue(feed);
  mocks.db.productFeed.upsert.mockResolvedValue(feed);
});

describe("a bulk export Shopify refuses to start", () => {
  it("marks the catalog scan failed and lets the queue retry", async () => {
    mocks.graphql.mockRejectedValue(denied);
    await expect(startFullSync(shop)).rejects.toThrow("Access denied");
    expect(mocks.db.catalogSync.update).toHaveBeenCalledWith(failedRow);
    expect(mocks.enqueuePollBulk).not.toHaveBeenCalled();
  });

  it("keeps the original error if saving the failure fails too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.graphql.mockRejectedValue(denied);
    mocks.db.catalogSync.update.mockRejectedValue(new Error("db down"));
    await expect(startFullSync(shop)).rejects.toThrow("Access denied");
  });

  it("marks the ChatGPT feed build failed too", async () => {
    mocks.graphql.mockRejectedValue(denied);
    await expect(startFeedBuild(shop)).rejects.toThrow("Access denied");
    expect(mocks.db.catalogSync.update).toHaveBeenCalledWith(failedRow);
    expect(mocks.db.productFeed.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });

  it("still starts polling when Shopify accepts the export", async () => {
    mocks.graphql.mockResolvedValue({
      bulkOperationRunQuery: {
        bulkOperation: { id: "gid://bulk/1", status: "CREATED" },
        userErrors: [],
      },
    });
    await startFullSync(shop);
    expect(mocks.enqueuePollBulk).toHaveBeenCalledWith(shop, "sync1", 10_000);
  });
});

describe("ensureInitialSync", () => {
  it("queues a scan only when nothing blocks it", async () => {
    await ensureInitialSync(shop);
    expect(mocks.enqueueFullSync).toHaveBeenCalledTimes(1);
    mocks.db.catalogSync.findFirst.mockResolvedValue({ id: "sync1" });
    await ensureInitialSync(shop);
    expect(mocks.enqueueFullSync).toHaveBeenCalledTimes(1);
  });
});
