import { shopifyGraphql, type AdminClient } from "./shopify-graphql.server";

// Switches on Gemi's web pixel for a store (it starts off until the app
// creates it), and keeps its collect URL current when the app URL changes,
// as it does on every `npm run dev` tunnel.

export function pixelSettings(shop: string) {
  const appUrl = (process.env.SHOPIFY_APP_URL || "").replace(/\/$/, "");
  return { collectUrl: `${appUrl}/pixel/collect`, shop };
}

export async function ensureWebPixel(admin: AdminClient, shop: string) {
  const settings = JSON.stringify(pixelSettings(shop));

  const created = await shopifyGraphql<{
    webPixelCreate: {
      webPixel: { id: string } | null;
      userErrors: { code?: string; message: string }[];
    };
  }>(
    admin,
    `#graphql
      mutation GemiPixelCreate($settings: JSON!) {
        webPixelCreate(webPixel: { settings: $settings }) {
          webPixel { id }
          userErrors { code message }
        }
      }`,
    { settings },
  );
  if (created.webPixelCreate.webPixel) return;

  // Already exists (reinstall or new dev tunnel): update its settings.
  const existing = await shopifyGraphql<{ webPixel: { id: string } | null }>(
    admin,
    `#graphql
      query GemiPixel { webPixel { id } }`,
  );
  if (!existing.webPixel) {
    throw new Error(
      `Web pixel not created: ${created.webPixelCreate.userErrors.map((e) => e.message).join("; ")}`,
    );
  }
  const updated = await shopifyGraphql<{
    webPixelUpdate: { userErrors: { message: string }[] };
  }>(
    admin,
    `#graphql
      mutation GemiPixelUpdate($id: ID!, $settings: JSON!) {
        webPixelUpdate(id: $id, webPixel: { settings: $settings }) {
          userErrors { message }
        }
      }`,
    { id: existing.webPixel.id, settings },
  );
  if (updated.webPixelUpdate.userErrors.length) {
    throw new Error(
      `Web pixel update failed: ${updated.webPixelUpdate.userErrors.map((e) => e.message).join("; ")}`,
    );
  }
}
