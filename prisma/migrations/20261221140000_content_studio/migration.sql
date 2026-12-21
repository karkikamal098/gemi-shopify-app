-- Content studio
CREATE TABLE "ContentDraft" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "bodyHtml" TEXT NOT NULL DEFAULT '',
    "metaDescription" TEXT NOT NULL DEFAULT '',
    "error" TEXT,
    "model" TEXT,
    "resourceGid" TEXT,
    "visible" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),
    CONSTRAINT "ContentDraft_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ContentDraft_shop_status_idx" ON "ContentDraft"("shop", "status");
CREATE INDEX "ContentDraft_shop_createdAt_idx" ON "ContentDraft"("shop", "createdAt");
