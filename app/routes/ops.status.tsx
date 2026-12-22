import { timingSafeEqual } from "node:crypto";
import type { LoaderFunctionArgs } from "react-router";

import { collectHealth } from "../lib/ops/health.server";
import { alertLimits, evaluateAlerts } from "../lib/ops/alerts";

// Private status page for whoever runs Gemi: /ops/status?token=<OPS_TOKEN>
// (or the header "Authorization: Bearer <OPS_TOKEN>"). Add &format=json for
// monitoring tools. Without OPS_TOKEN set (24+ characters) the page doesn't exist.

function authorized(request: Request): boolean {
  const expected = process.env.OPS_TOKEN ?? "";
  if (expected.length < 24) return false;
  const header = request.headers
    .get("authorization")
    ?.replace(/^Bearer\s+/i, "");
  const given = header || new URL(request.url).searchParams.get("token") || "";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const esc = (value: unknown) =>
  String(value).replace(
    /[&<>"]/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string,
  );

export const loader = async ({ request }: LoaderFunctionArgs) => {
  if (!authorized(request)) return new Response("Not found", { status: 404 });
  const health = await collectHealth();
  const alerts = evaluateAlerts(health, alertLimits());
  const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

  if (new URL(request.url).searchParams.get("format") === "json") {
    return Response.json(
      { ok: alerts.length === 0, alerts, health },
      { headers },
    );
  }

  const rows = (cells: unknown[][]) =>
    cells
      .map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`)
      .join("");
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="60">
<title>Gemi status</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;max-width:960px;margin:24px auto;padding:0 16px;color:#1a1a1a}
h1{font-size:22px}h2{font-size:17px;margin-top:28px}table{border-collapse:collapse;width:100%}
td,th{border-bottom:1px solid #e3e3e3;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f6f6f7}
.ok{color:#0a7d3e}.bad{color:#b42318}small{color:#666}
</style></head><body>
<h1>Gemi status <small>${esc(health.checkedAt)} UTC · refreshes every minute</small></h1>
<p class="${alerts.length ? "bad" : "ok"}">${
    alerts.length
      ? alerts.map((a) => esc(a.message)).join("<br>")
      : "No alerts."
  }</p>
<h2>Stores</h2>
<table>${rows([
    ["Active", health.stores.active],
    ["On trial", health.stores.trialing],
    ...Object.entries(health.stores.byPlan).map(([plan, n]) => [
      `Plan: ${plan}`,
      n,
    ]),
  ])}</table>
<h2>Queues</h2>
<table><tr><th>Queue</th><th>Waiting</th><th>Active</th><th>Delayed</th><th>Failed (kept)</th><th>Latest failures</th></tr>${rows(
    health.queues.map((q) => [
      q.name,
      q.waiting,
      q.active,
      q.delayed,
      q.failed,
      q.recentFailures.map((f) => `${f.name}: ${f.reason}`).join(" / ") || "–",
    ]),
  )}</table>
<h2>AI checks, last 24 hours</h2>
<table><tr><th>Assistant</th><th>Runs</th><th>Errors</th><th>Rate-limited</th></tr>${rows(
    health.engines.map((e) => [e.engine, e.runs, e.errors, e.rateLimited]),
  )}</table>
<h2>Last 24 hours</h2>
<table>${rows([
    ["Webhooks received", health.last24h.webhooks],
    ["Catalog syncs failed", health.last24h.catalogSyncsFailed],
    ["ChatGPT feed builds failed", health.last24h.feedBuildsFailed],
    ["AI product fix drafts", health.last24h.aiFixDrafts],
    ["Content drafts", health.last24h.contentDrafts],
    ["Accuracy issues found", health.last24h.accuracyIssuesFound],
    ["Exports running over 6 hours", health.stuckSyncs],
    ["AI calls today (UTC)", health.aiCallsToday],
  ])}</table>
<p><small>Webhook delivery failures on Shopify's side are shown in the Dev Dashboard under the app's Monitoring.</small></p>
</body></html>`;
  return new Response(html, {
    headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
  });
};
