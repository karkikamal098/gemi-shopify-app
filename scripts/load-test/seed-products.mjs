#!/usr/bin/env node
// Load test, part 1: fills a DEVELOPMENT store with many test products in one
// bulk import, so you can see how Gemi's catalog sync, scores, fixes and feed
// behave with a large catalog. Never run this against a real store.
//
//   SHOP=my-test-store.myshopify.com ADMIN_TOKEN=shpat_... COUNT=10000 \
//     node scripts/load-test/seed-products.mjs
//
// ADMIN_TOKEN: an Admin API access token for the dev store with write_products,
// e.g. from a custom app created in that store's admin (Settings > Apps >
// Develop apps). COUNT products × VARIANTS variants are created.
//
// Shopify limit: once a store has 50,000 variants, it can create only 1,000
// new variants a day. Keep COUNT × VARIANTS under 50,000.

const SHOP = process.env.SHOP;
const TOKEN = process.env.ADMIN_TOKEN;
const COUNT = Number(process.env.COUNT || 10000);
const VARIANTS = Math.min(Math.max(Number(process.env.VARIANTS || 3), 1), 5);
const API = process.env.API_VERSION || "2026-10";

if (!SHOP || !TOKEN || !/\.myshopify\.com$/.test(SHOP)) {
  console.error("Set SHOP (…myshopify.com) and ADMIN_TOKEN. See the top of this file.");
  process.exit(1);
}
if (COUNT * VARIANTS > 50000) {
  console.error(`COUNT × VARIANTS = ${COUNT * VARIANTS}. Keep it under 50,000 (Shopify's daily limit kicks in above that).`);
  process.exit(1);
}

async function gql(query, variables = {}) {
  const response = await fetch(`https://${SHOP}/admin/api/${API}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": TOKEN },
    body: JSON.stringify({ query, variables }),
  });
  const body = await response.json();
  if (!response.ok || body.errors) throw new Error(JSON.stringify(body.errors ?? body).slice(0, 500));
  return body.data;
}

// The store must be a development store: refuse otherwise.
const { shop } = await gql(`{ shop { name plan { partnerDevelopment } } }`);
if (!shop.plan.partnerDevelopment) {
  console.error(`${shop.name} is not a development store. Stopping.`);
  process.exit(1);
}

const TYPES = ["Coffee dripper", "Mug", "Kettle", "Grinder", "Filter papers", "Tea set", "Carafe", "Scale"];
const SIZES = ["Small", "Medium", "Large", "XL", "XXL"].slice(0, VARIANTS);
const lines = [];
for (let i = 1; i <= COUNT; i++) {
  const type = TYPES[i % TYPES.length];
  // A mix of good and weak product data, so Gemi finds things to fix.
  const weak = i % 3 === 0;
  lines.push(
    JSON.stringify({
      input: {
        title: `Load test ${type} ${i}`,
        status: "ACTIVE",
        vendor: weak ? "" : "Gemi Load Test",
        productType: type,
        tags: ["gemi-load-test"],
        descriptionHtml: weak
          ? "<p>Nice.</p>"
          : `<p>Test ${type.toLowerCase()} number ${i}, made for checking how apps handle large catalogs. Sturdy, simple and easy to clean.</p>`,
        ...(weak ? {} : { seo: { title: `Load test ${type} ${i}`, description: `A test ${type.toLowerCase()} for load testing.` } }),
        productOptions: [{ name: "Size", values: SIZES.map((name) => ({ name })) }],
        variants: SIZES.map((size, v) => ({
          optionValues: [{ optionName: "Size", name: size }],
          price: (9.99 + (i % 50) + v * 5).toFixed(2),
          sku: `LT-${i}-${v + 1}`,
        })),
      },
    }),
  );
}
const file = new Blob([lines.join("\n")], { type: "text/jsonl" });
console.log(`Prepared ${COUNT} products (${COUNT * VARIANTS} variants), ${(file.size / 1024 / 1024).toFixed(1)} MB.`);

const staged = await gql(
  `mutation Stage($input: [StagedUploadInput!]!) {
    stagedUploadsCreate(input: $input) {
      stagedTargets { url parameters { name value } }
      userErrors { field message }
    }
  }`,
  { input: [{ resource: "BULK_MUTATION_VARIABLES", filename: "products.jsonl", mimeType: "text/jsonl", httpMethod: "POST" }] },
);
const target = staged.stagedUploadsCreate.stagedTargets?.[0];
if (!target) throw new Error(JSON.stringify(staged.stagedUploadsCreate.userErrors));

const form = new FormData();
for (const p of target.parameters) form.append(p.name, p.value);
form.append("file", file, "products.jsonl");
const upload = await fetch(target.url, { method: "POST", body: form });
if (!upload.ok) throw new Error(`Upload failed: HTTP ${upload.status} ${(await upload.text()).slice(0, 300)}`);
const path = target.parameters.find((p) => p.name === "key")?.value;

const run = await gql(
  `mutation Run($mutation: String!, $path: String!) {
    bulkOperationRunMutation(mutation: $mutation, stagedUploadPath: $path) {
      bulkOperation { id status }
      userErrors { field message }
    }
  }`,
  {
    path,
    mutation: `mutation Seed($input: ProductSetInput!) {
      productSet(input: $input, synchronous: true) { product { id } userErrors { field message } }
    }`,
  },
);
const op = run.bulkOperationRunMutation.bulkOperation;
if (!op) throw new Error(JSON.stringify(run.bulkOperationRunMutation.userErrors));
console.log(`Bulk import started: ${op.id}`);

const started = Date.now();
for (;;) {
  await new Promise((r) => setTimeout(r, 10_000));
  const { node } = await gql(`query($id: ID!) { node(id: $id) { ... on BulkOperation { status objectCount errorCode url } } }`, {
    id: op.id,
  });
  const minutes = ((Date.now() - started) / 60000).toFixed(1);
  console.log(`${minutes} min: ${node.status}, ${node.objectCount} done`);
  if (!["CREATED", "RUNNING"].includes(node.status)) {
    if (node.errorCode) console.log(`Error: ${node.errorCode}`);
    if (node.url) console.log(`Results (check for userErrors): ${node.url}`);
    break;
  }
}
console.log(
  "Done. Open Gemi on this store: it syncs the catalog (watch the worker log and /ops/status).\n" +
    "To remove the test products later, filter products by the tag gemi-load-test in the Shopify admin.",
);
