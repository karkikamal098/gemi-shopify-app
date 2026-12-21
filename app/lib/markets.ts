// Markets and languages a tracked prompt can be asked in (Pro). A fixed list:
// it needs no extra Shopify permission. Codes are ISO 3166-1 (countries) and
// ISO 639-1 (languages).

export const COUNTRIES: Record<string, string> = {
  US: "United States",
  CA: "Canada",
  MX: "Mexico",
  BR: "Brazil",
  AR: "Argentina",
  CL: "Chile",
  CO: "Colombia",
  GB: "United Kingdom",
  IE: "Ireland",
  FR: "France",
  DE: "Germany",
  AT: "Austria",
  CH: "Switzerland",
  NL: "Netherlands",
  BE: "Belgium",
  LU: "Luxembourg",
  ES: "Spain",
  PT: "Portugal",
  IT: "Italy",
  SE: "Sweden",
  NO: "Norway",
  DK: "Denmark",
  FI: "Finland",
  PL: "Poland",
  CZ: "Czechia",
  GR: "Greece",
  TR: "Türkiye",
  AE: "United Arab Emirates",
  SA: "Saudi Arabia",
  IL: "Israel",
  ZA: "South Africa",
  NG: "Nigeria",
  KE: "Kenya",
  EG: "Egypt",
  IN: "India",
  NP: "Nepal",
  PK: "Pakistan",
  BD: "Bangladesh",
  LK: "Sri Lanka",
  SG: "Singapore",
  MY: "Malaysia",
  ID: "Indonesia",
  TH: "Thailand",
  VN: "Vietnam",
  PH: "Philippines",
  JP: "Japan",
  KR: "South Korea",
  CN: "China",
  HK: "Hong Kong",
  TW: "Taiwan",
  AU: "Australia",
  NZ: "New Zealand",
};

export const LANGUAGES: Record<string, string> = {
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  it: "Italian",
  pt: "Portuguese",
  nl: "Dutch",
  sv: "Swedish",
  da: "Danish",
  no: "Norwegian",
  fi: "Finnish",
  pl: "Polish",
  cs: "Czech",
  el: "Greek",
  tr: "Turkish",
  ar: "Arabic",
  he: "Hebrew",
  hi: "Hindi",
  ne: "Nepali",
  bn: "Bengali",
  ur: "Urdu",
  id: "Indonesian",
  ms: "Malay",
  th: "Thai",
  vi: "Vietnamese",
  ja: "Japanese",
  ko: "Korean",
  zh: "Chinese",
};

export interface Market {
  country: string | null;
  language: string | null;
}

export function cleanMarket(country: unknown, language: unknown): Market {
  const c = typeof country === "string" ? country.toUpperCase() : "";
  const l = typeof language === "string" ? language.toLowerCase() : "";
  return {
    country: c in COUNTRIES ? c : null,
    language: l in LANGUAGES ? l : null,
  };
}

export function hasMarket(market: Market | null | undefined): market is Market {
  return Boolean(market && (market.country || market.language));
}

/** "France · French", "France", "French", or "Default". */
export function marketLabel(market: Market | null | undefined): string {
  if (!hasMarket(market)) return "Default";
  return [
    market.country ? COUNTRIES[market.country] : null,
    market.language ? LANGUAGES[market.language] : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Instruction added to the AI request when a market is set. */
export function marketInstruction(
  market: Market | null | undefined,
): string | null {
  if (!hasMarket(market)) return null;
  const parts: string[] = [];
  if (market.country)
    parts.push(
      `The user is a shopper in ${COUNTRIES[market.country]}; recommend what they can buy there.`,
    );
  if (market.language) parts.push(`Answer in ${LANGUAGES[market.language]}.`);
  return parts.join(" ");
}
