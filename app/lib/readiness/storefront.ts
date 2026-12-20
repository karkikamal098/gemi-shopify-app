// Pure checks on theme settings and storefront HTML (no network, no database).

// Handle of Gemi's app embed block (extensions/gemi-schema/blocks/gemi-schema.liquid).
// Theme settings store enabled embeds as ".../blocks/gemi-schema/<uuid>".
const EMBED_BLOCK_MARKER = "/blocks/gemi-schema/";
/** Is Gemi's app embed switched on in the published theme? null = couldn't tell. */
export function embedEnabledIn(settingsData: unknown): boolean | null {
  const blocks = (
    settingsData as {
      current?: {
        blocks?: Record<string, { type?: string; disabled?: boolean }>;
      };
    }
  )?.current?.blocks;
  if (!blocks) return false;
  return Object.values(blocks).some(
    (block) =>
      typeof block?.type === "string" &&
      block.type.includes(EMBED_BLOCK_MARKER) &&
      block.disabled !== true,
  );
}

/** Product JSON-LD the theme outputs itself (not Gemi's, which is marked data-gemi). */
export function themeHasProductSchema(html: string): boolean {
  const scripts =
    html.match(/<script[^>]*application\/ld\+json[^>]*>[\s\S]*?<\/script>/gi) ??
    [];
  return scripts.some(
    (script) =>
      !/data-gemi=/i.test(script.slice(0, 200)) &&
      /"@type"\s*:\s*"Product"/.test(script),
  );
}
