import { createHmac } from "node:crypto";

/**
 * Salted one-way hash of a shop domain. Used where Gemi must remember a store
 * after its data is deleted (trial ledger, compliance audit log) without
 * keeping the domain itself.
 */
export function hashShop(shop: string): string {
  const salt = process.env.SHOP_HASH_SALT;
  if (!salt) {
    throw new Error("SHOP_HASH_SALT is not set. Add it to your environment.");
  }
  return createHmac("sha256", salt)
    .update(shop.trim().toLowerCase())
    .digest("hex");
}
