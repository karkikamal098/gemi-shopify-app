// Gemi's privacy policy, served at /privacy for the App Store listing.
// Keep it in step with what the code actually does. The business details come
// from LEGAL_NAME, LEGAL_ADDRESS and SUPPORT_EMAIL; fill them in before submitting.

export const PRIVACY_UPDATED = "2026-12-22";

export interface PolicySection {
  heading: string;
  paragraphs: string[];
  list?: string[];
}

export function privacyPolicy(business: {
  name: string;
  address: string;
  email: string;
  hosting: string;
}): PolicySection[] {
  return [
    {
      heading: "Who we are",
      paragraphs: [
        `Gemi: ChatGPT Claude SEO AEO ("Gemi") is a Shopify app run by ${business.name}, ${business.address}. This policy explains what information Gemi handles when a merchant installs it, why, and for how long. Questions go to ${business.email}.`,
      ],
    },
    {
      heading: "Information from your Shopify store",
      paragraphs: [
        "When you install Gemi, Shopify gives it access to the parts of your store you approve. Gemi reads and keeps:",
      ],
      list: [
        "Store details: shop domain, store name, primary domain, currency and your Gemi plan.",
        "Products: titles, descriptions, product types, categories, prices, stock availability, image addresses and alt text, SEO fields and review rating metafields. Gemi uses these to score how well AI assistants can understand your catalog, to write drafts you ask for, and to build the ChatGPT product feed on plans that include it.",
        "Store policies: your refund and shipping policy text, used to check what AI assistants say about your store.",
        "Theme settings: whether Gemi's structured data block is turned on. Gemi does not edit your theme files.",
        "Content you create in Gemi: tracked prompts, AI drafts, and the changes you apply (with the previous value, so you can undo them).",
      ],
    },
    {
      heading: "Information about your shoppers",
      paragraphs: [
        "Gemi does not collect or store shoppers' names, email addresses, postal addresses, phone numbers or payment details.",
        "Gemi's web pixel runs only for visitors who allow analytics under your store's cookie settings. It records which AI assistant a visit came from (for example ChatGPT or Perplexity), and the amount and currency of orders placed after such a visit. Gemi stores only daily totals per assistant. To avoid counting an order twice, it keeps a one-way hash of the checkout reference for 7 days and then deletes it.",
        "Because Gemi holds no personal information about shoppers, there is nothing to return or delete when Shopify sends a customer data request or a customer deletion request. Gemi still answers those requests and logs that it received them.",
      ],
    },
    {
      heading: "Services Gemi uses",
      paragraphs: ["Gemi shares the minimum it needs with these services:"],
      list: [
        "AI providers (OpenAI, Google, Perplexity, Anthropic, xAI and Meta): the questions you track, and for AI drafts the product or store facts the draft is written from (drafts go to OpenAI, Google or Anthropic only). No shopper information is sent. OpenAI, Perplexity, Anthropic and xAI say that data sent through their APIs isn't used to train their models. Meta and Google may use the data they receive to improve their models and services: Gemi sends Meta only the questions you track, and Google receives your questions and, for AI drafts, product or store facts.",
        "IndexNow (api.indexnow.org): the web addresses of products that changed, so search engines such as Bing can refresh them.",
        "OpenAI, only if you choose to submit your ChatGPT product feed to them: the feed contains your public product information.",
        `Hosting: Gemi runs on servers rented from Hetzner Online GmbH in ${business.hosting}, where its database and job queue are kept.`,
      ],
    },
    {
      heading: "How long Gemi keeps information",
      paragraphs: [
        "Gemi keeps store information while the app is installed. Shopify sends a store deletion request 48 hours after you uninstall, and Gemi then deletes your store's products, scores, prompts, results, drafts, feed and settings.",
        "Gemi keeps one record after that: a one-way hash of your shop domain and the date your free trial started, so the trial can't be restarted by reinstalling. It can't be turned back into your shop domain.",
        "Database backups are kept for 14 days and then deleted.",
      ],
    },
    {
      heading: "Your choices and rights",
      paragraphs: [
        "You can remove Gemi at any time from your Shopify admin, which starts the deletion described above. You can ask us what information Gemi holds about your store, ask us to correct it, or ask for it to be deleted sooner, by writing to " +
          `${business.email}. If you are in the European Economic Area, the United Kingdom or California, you have these rights under the GDPR, the UK GDPR or the CCPA, and you may complain to your local data protection authority.`,
        "Gemi does not sell personal information and does not use it for advertising.",
      ],
    },
    {
      heading: "Security",
      paragraphs: [
        "Connections to Gemi are encrypted. Access to the servers and database is limited to the people who run Gemi. Shopify access tokens are stored only on Gemi's servers and used only to provide the app.",
      ],
    },
    {
      heading: "Changes",
      paragraphs: [
        `If this policy changes, the new version is posted on this page with a new date. Last updated ${PRIVACY_UPDATED}.`,
      ],
    },
  ];
}
