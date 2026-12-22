import { PRIVACY_UPDATED, privacyPolicy } from "../lib/legal/privacy";

// Public privacy policy page for the App Store listing: /privacy
const esc = (value: string) =>
  value.replace(
    /[&<>"]/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string,
  );

export const loader = async () => {
  const business = {
    name: process.env.LEGAL_NAME || "[business name]",
    address: process.env.LEGAL_ADDRESS || "[business address]",
    email: process.env.SUPPORT_EMAIL || "[support email]",
    hosting: process.env.HOSTING_LOCATION || "[server location, e.g. Germany]",
  };
  const sections = privacyPolicy(business)
    .map(
      (s) =>
        `<h2>${esc(s.heading)}</h2>${s.paragraphs.map((p) => `<p>${esc(p)}</p>`).join("")}${
          s.list
            ? `<ul>${s.list.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`
            : ""
        }`,
    )
    .join("");
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacy policy · Gemi</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#1a1a1a}
h1{font-size:28px;margin-bottom:4px}h2{font-size:19px;margin-top:32px}p.date{color:#666;margin-top:0}li{margin:6px 0}</style>
</head><body><h1>Privacy policy</h1><p class="date">Gemi: ChatGPT Claude SEO AEO · updated ${PRIVACY_UPDATED}</p>${sections}</body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
};
