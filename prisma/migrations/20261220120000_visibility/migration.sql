-- AlterTable
ALTER TABLE "Shop" ADD COLUMN     "trialEndsAt" TIMESTAMP(3),
ADD COLUMN     "brandNames" TEXT[];

-- CreateTable
CREATE TABLE "TrackedPrompt" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TrackedPrompt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VisibilityResult" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "promptId" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "ranAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mentioned" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER,
    "cited" BOOLEAN NOT NULL DEFAULT false,
    "competitors" TEXT[],
    "citations" TEXT[],
    "excerpt" TEXT,
    "error" TEXT,

    CONSTRAINT "VisibilityResult_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TrackedPrompt_shop_idx" ON "TrackedPrompt"("shop");

-- CreateIndex
CREATE INDEX "VisibilityResult_shop_promptId_engine_ranAt_idx" ON "VisibilityResult"("shop", "promptId", "engine", "ranAt");

-- CreateIndex
CREATE INDEX "VisibilityResult_shop_ranAt_idx" ON "VisibilityResult"("shop", "ranAt");
