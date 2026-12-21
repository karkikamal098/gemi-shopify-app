-- ChatGPT product feed
CREATE TABLE "ProductFeed" (
    "shop" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "rows" INTEGER NOT NULL DEFAULT 0,
    "products" INTEGER NOT NULL DEFAULT 0,
    "skipped" INTEGER NOT NULL DEFAULT 0,
    "bytes" INTEGER NOT NULL DEFAULT 0,
    "data" BYTEA,
    "error" TEXT,
    "generatedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ProductFeed_pkey" PRIMARY KEY ("shop")
);
CREATE UNIQUE INDEX "ProductFeed_token_key" ON "ProductFeed"("token");
