-- AlterTable
ALTER TABLE "Shop" ADD COLUMN     "indexNowKey" TEXT,
ADD COLUMN     "indexNowLastSubmitAt" TIMESTAMP(3),
ADD COLUMN     "indexNowLastStatus" INTEGER,
ADD COLUMN     "indexNowSubmitted" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "StoreCheck" (
    "shop" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "primaryUrl" TEXT,
    "passwordProtected" BOOLEAN,
    "blockedAiBots" TEXT[],
    "robotsReachable" BOOLEAN,
    "llmsTxtReachable" BOOLEAN,
    "agentsMdReachable" BOOLEAN,
    "schemaEmbedEnabled" BOOLEAN,
    "themeProductSchema" BOOLEAN,
    "indexNowKeyReachable" BOOLEAN,
    "error" TEXT,

    CONSTRAINT "StoreCheck_pkey" PRIMARY KEY ("shop")
);
