// Reading an AI answer: is the store mentioned, where in the list, is its
// site cited, and which other brands were recommended. Pure: unit tested.

export interface Brand {
  names: string[]; // e.g. ["Acme Mugs"]
  domains: string[]; // e.g. ["acmemugs.com", "acme-mugs.myshopify.com"]
}

export interface Analysis {
  mentioned: boolean;
  position: number | null;
  cited: boolean;
  competitors: string[];
  excerpt: string | null;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function brandPattern(brand: Brand): RegExp | null {
  const terms = [
    ...brand.names.map((n) => n.trim()).filter((n) => n.length >= 3),
    ...brand.domains.map((d) => d.replace(/^www\./, "")),
  ];
  if (!terms.length) return null;
  // Whole words/phrases only, any case: "Acme" must not match "Acmeware".
  return new RegExp(
    `(^|[^\\p{L}\\p{N}])(${terms.map(escape).join("|")})(?=$|[^\\p{L}\\p{N}])`,
    "iu",
  );
}

const LIST_ITEM = /^\s*(?:\d+[.)]|[-*•])\s+(.*)$/;

/** Leading name of a list item: "**Acme Mugs** – great glaze" -> "Acme Mugs". */
export function itemName(item: string): string {
  const bold = item.match(/\*\*(.+?)\*\*/);
  const raw = bold ? bold[1] : item.split(/\s[–—-]\s|:\s|\s\(/)[0];
  return raw
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`#]/g, "")
    .trim()
    .slice(0, 80);
}

export function analyzeAnswer(
  text: string,
  citations: string[],
  brand: Brand,
): Analysis {
  const pattern = brandPattern(brand);
  const mentioned = Boolean(pattern && pattern.test(text));

  const items = text
    .split(/\r?\n/)
    .map((line) => line.match(LIST_ITEM)?.[1])
    .filter((item): item is string => Boolean(item && item.trim()));

  let position: number | null = null;
  const competitors: string[] = [];
  items.forEach((item, index) => {
    const isOurs = pattern?.test(item) ?? false;
    if (isOurs && position === null) position = index + 1;
    if (!isOurs) {
      const name = itemName(item);
      if (
        name.length >= 2 &&
        name.split(/\s+/).length <= 6 &&
        !competitors.includes(name)
      )
        competitors.push(name);
    }
  });

  const domains = brand.domains.map((d) =>
    d.replace(/^www\./, "").toLowerCase(),
  );
  const cited = citations.some((url) => {
    try {
      const host = new URL(url).hostname.replace(/^www\./, "").toLowerCase();
      return domains.some((d) => host === d || host.endsWith(`.${d}`));
    } catch {
      return false;
    }
  });

  let excerpt: string | null = null;
  if (mentioned && pattern) {
    const sentence = text
      .split(/(?<=[.!?])\s+|\n+/)
      .find((s) => pattern.test(s));
    excerpt = sentence ? sentence.trim().slice(0, 300) : null;
  }

  return {
    mentioned,
    position,
    cited,
    competitors: competitors.slice(0, 10),
    excerpt,
  };
}
