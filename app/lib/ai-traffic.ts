import { isAiSource, type AiSourceKey } from "./ai-sources";

// Validation of what the pixel sends. Pure: unit tested.

export type PixelEvent =
  | { type: "visit"; shop: string; source: AiSourceKey }
  | {
      type: "order";
      shop: string;
      source: AiSourceKey;
      amount: number;
      currency: string | null;
      orderRef: string;
    };

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const MAX_ORDER_AMOUNT = 10_000_000;

export function parsePixelEvent(body: unknown): PixelEvent | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const shop = typeof b.shop === "string" ? b.shop.toLowerCase() : "";
  if (!SHOP_RE.test(shop) || !isAiSource(b.source)) return null;

  if (b.type === "visit") return { type: "visit", shop, source: b.source };

  if (b.type === "order") {
    const amount = Number(b.amount);
    const orderRef =
      typeof b.orderRef === "string" ? b.orderRef.slice(0, 200) : "";
    if (
      !Number.isFinite(amount) ||
      amount < 0 ||
      amount > MAX_ORDER_AMOUNT ||
      !orderRef
    )
      return null;
    const currency =
      typeof b.currency === "string" && /^[A-Z]{3}$/.test(b.currency)
        ? b.currency
        : null;
    return {
      type: "order",
      shop,
      source: b.source,
      amount: Math.round(amount * 100) / 100,
      currency,
      orderRef,
    };
  }
  return null;
}
