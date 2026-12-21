// Accuracy Guard: finds claims about the store in AI answers (prices, stock,
// returns, shipping) and compares them with the store's real data. Pure
// functions only, unit tested.
//
// It flags two levels:
//   WRONG       the answer contradicts the store's data or policy
//   UNVERIFIED  the answer promises something the store's policy doesn't say
// When Gemi can't tell (no policy text, another currency), it says nothing.

export type ClaimKind = "PRICE" | "STOCK" | "RETURNS" | "SHIPPING";
export type Severity = "WRONG" | "UNVERIFIED";

export interface PolicyFacts {
  returnsAccepted: boolean | null;
  returnDays: number | null;
  freeReturns: boolean | null;
  freeShipping: "always" | "threshold" | null; // null: the policy doesn't offer it (or there's no policy)
  freeShippingMin: number | null;
  hasShippingPolicy: boolean;
  hasRefundPolicy: boolean;
}

export interface CatalogProduct {
  productGid: string;
  title: string;
  priceMin: number | null;
  priceMax: number | null;
  currencyCode: string | null;
  availableVariants: number;
  variantCount: number;
}

export interface Finding {
  kind: ClaimKind;
  severity: Severity;
  claim: string; // the sentence from the AI answer
  expected: string; // what the store's data says
  productGid: string | null;
  productTitle: string | null;
}

// ---------------------------------------------------------------------------
// Policies
// ---------------------------------------------------------------------------

export function htmlText(html: string | null | undefined): string {
  return (html ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#39;|&rsquo;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function splitSentences(text: string): string[] {
  return text
    .replace(/\r/g, "")
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“*(\-•])|\n+/)
    .map((s) =>
      s
        .replace(/^[\s*•\-–\d.)#>]+/, "")
        .replace(/\*\*/g, "")
        .trim(),
    )
    .filter((s) => s.length > 0);
}

const NUMBER_WORDS: Record<string, number> = {
  seven: 7,
  ten: 10,
  fourteen: 14,
  fifteen: 15,
  twenty: 20,
  thirty: 30,
  forty: 40,
  sixty: 60,
  ninety: 90,
};

function daysIn(text: string): number | null {
  const m = text.match(
    /\b(\d{1,3}|seven|ten|fourteen|fifteen|twenty|thirty|forty|sixty|ninety)[\s-]*(?:\(\d+\)\s*)?(?:calendar\s+|business\s+)?days?\b/i,
  );
  if (!m) return null;
  const n = /^\d+$/.test(m[1])
    ? Number(m[1])
    : NUMBER_WORDS[m[1].toLowerCase()];
  return n && n > 0 && n <= 365 ? n : null;
}

const NO_RETURNS =
  /\b(we\s+(?:do\s+not|don't|cannot|can't)\s+(?:accept|offer)\s+returns|no\s+returns\s+(?:are\s+)?accepted|all\s+sales\s+are\s+final)\b/i;
const FREE_RETURNS =
  /\b(free\s+returns?|return\s+shipping\s+is\s+free|we\s+(?:will\s+)?(?:cover|pay(?:\s+for)?)\s+(?:the\s+)?return\s+shipping|prepaid\s+return\s+label)\b/i;
const PAID_RETURNS =
  /\b((?:customers?|you)\s+(?:are|is|will\s+be)\s+responsible\s+for\s+(?:paying\s+(?:for\s+)?)?(?:your\s+own\s+)?(?:the\s+)?(?:cost\s+of\s+)?return\s+shipping|return\s+shipping\s+costs?\s+(?:are|is)\s+(?:non-refundable|paid\s+by|the\s+responsibility)|deducted\s+from\s+(?:your|the)\s+refund)\b/i;

const MONEY = String.raw`(?:US\$|C\$|A\$|\$|€|£|₹|Rs\.?\s?|INR\s?|USD\s?|EUR\s?|GBP\s?|CAD\s?|AUD\s?)\s?(\d{1,3}(?:[,\s]\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`;

export function parseAmount(raw: string): number {
  return Number(raw.replace(/[,\s]/g, ""));
}

/** Facts from the store's refund and shipping policies. */
export function policyFacts(
  refundHtml: string | null | undefined,
  shippingHtml: string | null | undefined,
): PolicyFacts {
  const refund = htmlText(refundHtml);
  const shipping = htmlText(shippingHtml);

  let returnDays: number | null = null;
  for (const sentence of splitSentences(refund)) {
    if (/\b(return|refund|exchange)/i.test(sentence)) {
      returnDays = daysIn(sentence);
      if (returnDays) break;
    }
  }
  const returnsAccepted = refund ? !NO_RETURNS.test(refund) : null;
  const freeReturns = FREE_RETURNS.test(refund)
    ? true
    : PAID_RETURNS.test(refund)
      ? false
      : null;

  let freeShipping: PolicyFacts["freeShipping"] = null;
  let freeShippingMin: number | null = null;
  const threshold = shipping.match(
    new RegExp(
      String.raw`free\s+(?:standard\s+|ground\s+)?(?:shipping|delivery)[^.]{0,40}?(?:over|above|of|exceeding|on\s+orders\s+(?:over|above|of))\s+${MONEY}`,
      "i",
    ),
  );
  if (threshold) {
    freeShipping = "threshold";
    freeShippingMin = parseAmount(threshold[1]);
  } else if (
    /\bfree\s+(?:standard\s+)?(?:shipping|delivery)\s+(?:on|for)\s+(?:all|every)\s+orders?\b|\bwe\s+(?:offer|provide)\s+free\s+(?:shipping|delivery)\b(?![^.]{0,30}\b(?:over|above)\b)/i.test(
      shipping,
    )
  ) {
    freeShipping = "always";
  }

  return {
    returnsAccepted,
    returnDays: returnsAccepted === false ? null : returnDays,
    freeReturns,
    freeShipping,
    freeShippingMin,
    hasShippingPolicy: shipping.length > 0,
    hasRefundPolicy: refund.length > 0,
  };
}

// ---------------------------------------------------------------------------
// Claims in AI answers
// ---------------------------------------------------------------------------

const CURRENCY_OF: [RegExp, string][] = [
  [/US\$|USD|\bdollars?\b/i, "USD"],
  [/C\$|CAD/i, "CAD"],
  [/A\$|AUD/i, "AUD"],
  [/€|EUR|\beuros?\b/i, "EUR"],
  [/£|GBP|\bpounds?\b/i, "GBP"],
  [/₹|Rs\.?|INR|\brupees?\b/i, "INR"],
  [/\$/, "USD"],
];

export interface PriceMention {
  amount: number;
  currency: string | null;
}

export function priceMentions(sentence: string): PriceMention[] {
  const found: PriceMention[] = [];
  const re = new RegExp(MONEY, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(sentence))) {
    const symbol = m[0].slice(0, m[0].length - m[1].length);
    const currency =
      CURRENCY_OF.find(([pattern]) => pattern.test(symbol))?.[1] ?? null;
    found.push({ amount: parseAmount(m[1]), currency });
  }
  const after =
    /(?<![\d.,])((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s?(USD|EUR|GBP|INR|CAD|AUD|dollars|euros|pounds|rupees)\b/gi;
  while ((m = after.exec(sentence))) {
    const amount = parseAmount(m[1]);
    const currency =
      CURRENCY_OF.find(([pattern]) => pattern.test(m![2]))?.[1] ?? null;
    if (!found.some((f) => f.amount === amount))
      found.push({ amount, currency });
  }
  return found.filter((f) => f.amount > 0);
}

function money(amount: number, currency: string | null) {
  try {
    return currency
      ? amount.toLocaleString("en", { style: "currency", currency })
      : amount.toFixed(2);
  } catch {
    return `${amount.toFixed(2)} ${currency ?? ""}`.trim();
  }
}

function priceRange(p: CatalogProduct): string {
  if (p.priceMin === null) return "unknown";
  return p.priceMax !== null && p.priceMax !== p.priceMin
    ? `${money(p.priceMin, p.currencyCode)}–${money(p.priceMax, p.currencyCode)}`
    : money(p.priceMin, p.currencyCode);
}

const OUT_OF_STOCK =
  /\b(out\s+of\s+stock|sold\s+out|discontinued|no\s+longer\s+(?:available|sold|made)|currently\s+unavailable)\b/i;
const IN_STOCK =
  /\b(in\s+stock|available\s+now|ships\s+(?:today|immediately))\b/i;

function mentionsTitle(sentence: string, title: string) {
  return sentence.toLowerCase().includes(title.toLowerCase());
}

const TOLERANCE = 0.05; // 5% either side, plus rounding

/** All findings for one AI answer. */
export function findClaims(
  answer: string,
  brandPattern: RegExp | null,
  products: CatalogProduct[],
  policy: PolicyFacts | null,
): Finding[] {
  const findings: Finding[] = [];
  const sentences = splitSentences(answer);
  const aboutStore = (i: number) =>
    Boolean(
      brandPattern &&
      (brandPattern.test(sentences[i]) ||
        (i > 0 && brandPattern.test(sentences[i - 1]))),
    );

  sentences.forEach((sentence, i) => {
    const claim = sentence.slice(0, 400);

    // Product-level: prices and stock, only when the sentence names the product.
    const named = products.filter(
      (p) => p.title.length >= 6 && mentionsTitle(sentence, p.title),
    );
    // Prefer the longest title ("Dripper Set" over "Dripper").
    named.sort((a, b) => b.title.length - a.title.length);
    const product = named[0];
    if (product) {
      const prices = priceMentions(sentence);
      const comparable = prices.filter(
        (p) =>
          !p.currency ||
          !product.currencyCode ||
          p.currency === product.currencyCode,
      );
      if (
        product.priceMin !== null &&
        comparable.length > 0 &&
        comparable.length === prices.length
      ) {
        const min = product.priceMin * (1 - TOLERANCE) - 0.5;
        const max =
          (product.priceMax ?? product.priceMin) * (1 + TOLERANCE) + 0.5;
        if (!comparable.some((p) => p.amount >= min && p.amount <= max)) {
          findings.push({
            kind: "PRICE",
            severity: "WRONG",
            claim,
            expected: `${product.title} costs ${priceRange(product)}.`,
            productGid: product.productGid,
            productTitle: product.title,
          });
        }
      }
      if (OUT_OF_STOCK.test(sentence) && product.availableVariants > 0) {
        findings.push({
          kind: "STOCK",
          severity: "WRONG",
          claim,
          expected: `${product.title} is in stock (${product.availableVariants} of ${product.variantCount} variants available).`,
          productGid: product.productGid,
          productTitle: product.title,
        });
      } else if (
        IN_STOCK.test(sentence) &&
        !OUT_OF_STOCK.test(sentence) &&
        product.availableVariants === 0 &&
        product.variantCount > 0
      ) {
        findings.push({
          kind: "STOCK",
          severity: "WRONG",
          claim,
          expected: `${product.title} is sold out.`,
          productGid: product.productGid,
          productTitle: product.title,
        });
      }
    }

    // Store-level: returns and shipping, only when the store is named nearby.
    if (!policy || !aboutStore(i)) return;

    const returnsTopic = /\b(returns?|refunds?|money[-\s]back)\b/i.test(
      sentence,
    );
    if (returnsTopic && policy.hasRefundPolicy) {
      const claimedDays = daysIn(sentence);
      if (
        /\b(no\s+returns|doesn't\s+(?:accept|allow)\s+returns|does\s+not\s+(?:accept|allow)\s+returns|final\s+sale)\b/i.test(
          sentence,
        )
      ) {
        if (policy.returnsAccepted) {
          findings.push({
            kind: "RETURNS",
            severity: "WRONG",
            claim,
            expected: policy.returnDays
              ? `Your policy accepts returns within ${policy.returnDays} days.`
              : "Your refund policy accepts returns.",
            productGid: null,
            productTitle: null,
          });
        }
      } else if (
        claimedDays &&
        policy.returnDays &&
        claimedDays !== policy.returnDays
      ) {
        findings.push({
          kind: "RETURNS",
          severity: "WRONG",
          claim,
          expected: `Your refund policy allows ${policy.returnDays} days, not ${claimedDays}.`,
          productGid: null,
          productTitle: null,
        });
      } else if (claimedDays && policy.returnsAccepted === false) {
        findings.push({
          kind: "RETURNS",
          severity: "WRONG",
          claim,
          expected: "Your refund policy says returns aren't accepted.",
          productGid: null,
          productTitle: null,
        });
      }
      if (
        /\bfree\s+returns?\b/i.test(sentence) &&
        policy.freeReturns !== true
      ) {
        findings.push({
          kind: "RETURNS",
          severity: policy.freeReturns === false ? "WRONG" : "UNVERIFIED",
          claim,
          expected:
            policy.freeReturns === false
              ? "Your refund policy says customers pay for return shipping."
              : "Your refund policy doesn't promise free returns.",
          productGid: null,
          productTitle: null,
        });
      }
    }

    if (
      /\bfree\s+(?:standard\s+)?(?:shipping|delivery)\b/i.test(sentence) &&
      policy.hasShippingPolicy
    ) {
      const threshold = sentence.match(
        new RegExp(String.raw`(?:over|above|of|exceeding)\s+${MONEY}`, "i"),
      );
      const claimedMin = threshold ? parseAmount(threshold[1]) : null;
      if (policy.freeShipping === null) {
        findings.push({
          kind: "SHIPPING",
          severity: "UNVERIFIED",
          claim,
          expected: "Your shipping policy doesn't mention free shipping.",
          productGid: null,
          productTitle: null,
        });
      } else if (
        policy.freeShipping === "threshold" &&
        policy.freeShippingMin !== null
      ) {
        if (
          claimedMin === null ||
          Math.abs(claimedMin - policy.freeShippingMin) > 0.5
        ) {
          findings.push({
            kind: "SHIPPING",
            severity: "WRONG",
            claim,
            expected: `Free shipping starts at orders over ${policy.freeShippingMin}, per your shipping policy.`,
            productGid: null,
            productTitle: null,
          });
        }
      }
    }
  });

  // One finding per kind and product per answer.
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = `${f.kind}|${f.productGid ?? ""}|${f.expected}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Stable key so the same mistake in the next run updates one issue. */
export function fingerprint(
  promptId: string,
  engine: string,
  f: Finding,
): string {
  return [
    promptId,
    engine,
    f.kind,
    f.productGid ?? "store",
    f.expected
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 80),
  ].join("|");
}
