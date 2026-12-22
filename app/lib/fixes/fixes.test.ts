import { describe, expect, it } from "vitest";
import {
  buildDraftPrompt,
  cleanLine,
  draftValues,
  editableToHtml,
  htmlToEditable,
  sameFieldValue,
  fieldForCheck,
  htmlToText,
  parseJsonReply,
  sanitizeDescriptionHtml,
  type ProductFacts,
} from "./fixes";

const facts: ProductFacts = {
  title: "Ceramic Pour-Over Coffee Dripper",
  descriptionText: "Nice dripper.",
  vendor: "Kiln & Co",
  productType: "Coffee dripper",
  category: "Home & Garden > Kitchen & Dining > Coffee Makers",
  tags: ["coffee", "ceramic"],
  options: [{ name: "Color", values: ["White", "Black"] }],
  priceMin: "28.00",
  priceMax: "32.00",
  currencyCode: "USD",
  seoTitle: null,
  seoDescription: null,
  shopName: "Kiln Store",
};

describe("fieldForCheck", () => {
  it("maps fixable checks and ignores the rest", () => {
    expect(fieldForCheck("short-description")).toBe("DESCRIPTION");
    expect(fieldForCheck("missing-alt")).toBe("ALT_TEXT");
    expect(fieldForCheck("no-price")).toBeNull();
  });
});

describe("buildDraftPrompt", () => {
  it("includes the product facts and the no-invention rule", () => {
    const prompt = buildDraftPrompt("DESCRIPTION", facts);
    expect(prompt.user).toContain("Ceramic Pour-Over Coffee Dripper");
    expect(prompt.user).toContain("Option Color: White, Black");
    expect(prompt.user).toContain("28.00–32.00 USD");
    expect(prompt.system).toContain("Never invent");
    expect(prompt.imageUrls).toEqual([]);
  });

  it("sends image URLs only for alt text", () => {
    const prompt = buildDraftPrompt("ALT_TEXT", facts, [
      {
        mediaGid: "gid://shopify/MediaImage/1",
        url: "https://cdn.shopify.com/a.jpg",
        position: 1,
      },
    ]);
    expect(prompt.imageUrls).toEqual(["https://cdn.shopify.com/a.jpg"]);
    expect(prompt.user).toContain("image 1");
  });

  it("hides Shopify's default variant option", () => {
    const prompt = buildDraftPrompt("SEO_TITLE", {
      ...facts,
      options: [{ name: "Title", values: ["Default Title"] }],
    });
    expect(prompt.user).not.toContain("Default Title");
  });
});

describe("parseJsonReply", () => {
  it("finds JSON inside extra text and code fences", () => {
    expect(parseJsonReply('Sure!\n```json\n{"seoTitle": "A"}\n```')).toEqual({
      seoTitle: "A",
    });
  });
  it("rejects replies without JSON", () => {
    expect(() => parseJsonReply("no json here")).toThrow();
  });
});

describe("sanitizeDescriptionHtml", () => {
  it("keeps simple formatting and strips everything else", () => {
    const html = sanitizeDescriptionHtml(
      '<p class="x">Hello <a href="https://evil.test">link</a></p><script>alert(1)</script><img src=x onerror=alert(1)><ul><li style="color:red"><strong>Bold</strong></li></ul>',
    );
    expect(html).toBe(
      "<p>Hello link</p><ul><li><strong>Bold</strong></li></ul>",
    );
  });
  it("escapes stray angle brackets", () => {
    expect(sanitizeDescriptionHtml("<p>size < 5 cm</p>")).toBe(
      "<p>size &lt; 5 cm</p>",
    );
  });
});

describe("cleanLine", () => {
  it("cuts at a word boundary", () => {
    const value = cleanLine(
      "Ceramic pour-over coffee dripper with a slow, even flow for bright cups",
      40,
    );
    expect(value.length).toBeLessThanOrEqual(40);
    expect(value.endsWith(" ")).toBe(false);
    expect(value).toBe("Ceramic pour-over coffee dripper with a");
  });
  it("removes quotes and tags", () => {
    expect(cleanLine('"<b>Kiln</b> dripper"', 70)).toBe("Kiln dripper");
  });
});

describe("draftValues", () => {
  it("returns a cleaned description", () => {
    const [draft] = draftValues("DESCRIPTION", {
      description:
        "<p>A hand-glazed ceramic dripper for one or two cups of pour-over coffee.</p>",
    });
    expect(htmlToText(draft.value)).toContain("hand-glazed");
  });

  it("rejects an empty description", () => {
    expect(() =>
      draftValues("DESCRIPTION", { description: "<p>Hi</p>" }),
    ).toThrow();
  });

  it("matches alt texts to images and drops unknown ones", () => {
    const images = [
      { mediaGid: "gid://shopify/MediaImage/1", url: "a", position: 1 },
      { mediaGid: "gid://shopify/MediaImage/2", url: "b", position: 2 },
    ];
    const drafts = draftValues(
      "ALT_TEXT",
      {
        altTexts: [
          { image: 1, alt: "Image of a white ceramic coffee dripper on a mug" },
          { image: 7, alt: "Unknown" },
          { image: 2, alt: "Black dripper from the side" },
        ],
      },
      images,
    );
    expect(drafts).toEqual([
      {
        value: "a white ceramic coffee dripper on a mug",
        mediaGid: "gid://shopify/MediaImage/1",
      },
      {
        value: "Black dripper from the side",
        mediaGid: "gid://shopify/MediaImage/2",
      },
    ]);
  });
});

describe("editable description text", () => {
  const html =
    "<p>A hand-glazed dripper &amp; stand.</p><ul><li><strong>Fits</strong> most mugs</li><li>Makes 1–2 cups</li></ul><p>Dishwasher safe.</p>";

  it("turns HTML into plain paragraphs and bullet lines", () => {
    expect(htmlToEditable(html)).toBe(
      "A hand-glazed dripper & stand.\n\n- Fits most mugs\n- Makes 1–2 cups\n\nDishwasher safe.",
    );
  });

  it("turns edited text back into HTML and escapes what was typed", () => {
    expect(
      editableToHtml("First <b>line</b> & more\nsecond line\n\n- one\n- two"),
    ).toBe(
      "<p>First &lt;b&gt;line&lt;/b&gt; &amp; more<br>second line</p><ul><li>one</li><li>two</li></ul>",
    );
  });

  it("round-trips without losing text", () => {
    expect(htmlToEditable(editableToHtml(htmlToEditable(html)))).toBe(
      htmlToEditable(html),
    );
  });
});

describe("sameFieldValue", () => {
  it("ignores HTML reformatting for descriptions only", () => {
    expect(
      sameFieldValue(
        "DESCRIPTION",
        "<p>A dripper.</p>",
        "<p>\n  A dripper.\n</p>",
      ),
    ).toBe(true);
    expect(
      sameFieldValue("DESCRIPTION", "<p>A dripper.</p>", "<p>A kettle.</p>"),
    ).toBe(false);
    expect(sameFieldValue("SEO_TITLE", " Dripper ", "Dripper")).toBe(true);
  });
});
