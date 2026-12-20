import { register } from "@shopify/web-pixels-extension";
import { aiSourceFrom } from "./ai-sources";

// Gemi AI traffic pixel.
// 1. On the first page of a visit, if the visitor came from an AI assistant,
//    count one visit for that assistant and remember it for 30 days.
// 2. On checkout_completed, if the buyer arrived from an AI assistant in the
//    last 30 days, count the order and its total for that assistant.
// Only the assistant's name, the page path and order totals are sent:
// no customer details, IP addresses or cart contents.

const STORAGE_KEY = "gemi_ai_source";
const SESSION_KEY = "gemi_session_counted";
const ATTRIBUTION_DAYS = 30;

register(({ analytics, browser, init, settings }) => {
  const collectUrl = settings.collectUrl as string;
  const shop = settings.shop as string;
  if (!collectUrl || !shop) return;

  const send = (payload: Record<string, unknown>) =>
    fetch(collectUrl, {
      method: "POST",
      // text/plain avoids a CORS preflight request.
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({ shop, ...payload }),
      keepalive: true,
    }).catch(() => undefined);

  analytics.subscribe("page_viewed", async (event) => {
    const already = await browser.sessionStorage.getItem(SESSION_KEY);
    if (already) return;
    await browser.sessionStorage.setItem(SESSION_KEY, "1");

    const source = aiSourceFrom(init.context.document.referrer, event.context.document.location.href);
    if (!source) return;
    await browser.localStorage.setItem(STORAGE_KEY, JSON.stringify({ source, at: Date.now() }));
    await send({ type: "visit", source, path: event.context.document.location.pathname });
  });

  analytics.subscribe("checkout_completed", async (event) => {
    const raw = await browser.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    let stored: { source?: string; at?: number };
    try {
      stored = JSON.parse(raw);
    } catch {
      return;
    }
    if (!stored.source || !stored.at || Date.now() - stored.at > ATTRIBUTION_DAYS * 86_400_000) return;

    const checkout = event.data.checkout;
    await send({
      type: "order",
      source: stored.source,
      amount: checkout.totalPrice?.amount ?? 0,
      currency: checkout.currencyCode ?? checkout.totalPrice?.currencyCode ?? null,
      // Lets the server count each order once even if the event repeats.
      orderRef: checkout.token ?? event.id,
    });
  });
});
