import type { ActionFunctionArgs } from "react-router";
import { parsePixelEvent } from "../lib/ai-traffic";
import { recordPixelEvent } from "../lib/ai-traffic.server";

// Public endpoint for the Gemi web pixel (extensions/gemi-pixel).
// The pixel runs in a sandbox on the storefront, so this answers any origin.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "86400",
};

export const loader = () => new Response(null, { status: 204, headers: CORS });

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method === "OPTIONS")
    return new Response(null, { status: 204, headers: CORS });

  const text = await request.text();
  if (text.length > 4096)
    return new Response(null, { status: 413, headers: CORS });

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400, headers: CORS });
  }
  const event = parsePixelEvent(body);
  if (!event) return new Response(null, { status: 400, headers: CORS });

  try {
    await recordPixelEvent(event);
  } catch (error) {
    console.error("pixel collect failed:", error);
  }
  // Always 204 for valid input: the shopper's page must never be affected.
  return new Response(null, { status: 204, headers: CORS });
};
