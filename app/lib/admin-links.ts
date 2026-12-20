/** Link that opens a product in Shopify admin from inside the embedded app. */
export function productAdminUrl(productGid: string): string {
  const id = productGid.split("/").pop();
  return `shopify://admin/products/${id}`;
}

/**
 * Opens the theme editor's App embeds panel with Gemi's structured-data embed
 * already switched on; the merchant only has to click Save.
 */
export function activateSchemaEmbedUrl(apiKey: string): string {
  return `shopify://admin/themes/current/editor?context=apps&activateAppId=${encodeURIComponent(apiKey)}/gemi-schema`;
}
