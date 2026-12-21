import { describe, expect, it } from "vitest";
import {
  buildContentPrompt,
  contentDraftValue,
  contentToEditable,
  editableToContent,
  handleFrom,
  sanitizeContentHtml,
  type ContentFacts,
} from "./content";

const facts: ContentFacts = {
  shopName: "Kiln Store",
  shopUrl: "https://kiln.example",
  currencyCode: "USD",
  topic: "Coffee drippers",
  notes: "Mention we glaze by hand",
  products: [
    {
      title: "Ceramic Dripper",
      priceMin: "28.00",
      priceMax: "32.00",
      description: "Hand-glazed.",
      url: null,
    },
  ],
  policies: { refund: "Returns within 30 days.", shipping: "" },
};

describe("buildContentPrompt", () => {
  it("includes catalog facts, notes and the no-invention rule", () => {
    const prompt = buildContentPrompt("FAQ", facts);
    expect(prompt.user).toContain(
      "Ceramic Dripper (28.00–32.00 USD): Hand-glazed.",
    );
    expect(prompt.user).toContain(
      "Notes from the store owner: Mention we glaze by hand",
    );
    expect(prompt.user).toContain("Refund policy: Returns within 30 days.");
    expect(prompt.user).not.toContain("Shipping policy");
    expect(prompt.system).toContain("Never invent");
    expect(buildContentPrompt("GUIDE", facts).user).toContain("buying guide");
  });
});

describe("sanitizeContentHtml", () => {
  it("keeps structure tags, maps other headings and strips the rest", () => {
    expect(
      sanitizeContentHtml(
        '<h1 id="x">Title</h1><h4>Sub</h4><p onclick="x">Hi <a href="y">there</a></p><script>bad()</script>',
      ),
    ).toBe("<h2>Title</h2><h3>Sub</h3><p>Hi there</p>");
  });
});

describe("editable text", () => {
  const html =
    "<h2>Does it fit my mug?</h2><p>Yes, <strong>most mugs</strong> &amp; carafes.</p><h3>Sizes</h3><ul><li>Small</li><li>Large</li></ul>";

  it("turns HTML into markdown-like text", () => {
    expect(contentToEditable(html)).toBe(
      "## Does it fit my mug?\n\nYes, **most mugs** & carafes.\n\n### Sizes\n\n- Small\n- Large",
    );
  });

  it("round-trips", () => {
    expect(editableToContent(contentToEditable(html))).toBe(html);
  });

  it("escapes typed HTML and handles a heading with text below it", () => {
    expect(editableToContent("## Q <b>?\nAnswer here")).toBe(
      "<h2>Q &lt;b&gt;?</h2><p>Answer here</p>",
    );
  });
});

describe("contentDraftValue", () => {
  it("accepts a long enough draft", () => {
    const body = `<h2>Q</h2><p>${"word ".repeat(90)}</p>`;
    const value = contentDraftValue("FAQ", {
      title: "Coffee dripper FAQ",
      bodyHtml: body,
      metaDescription: "Answers.",
    });
    expect(value.title).toBe("Coffee dripper FAQ");
  });
  it("rejects short drafts", () => {
    expect(() =>
      contentDraftValue("GUIDE", {
        title: "Guide",
        bodyHtml: "<p>Too short</p>",
      }),
    ).toThrow();
  });
});

describe("handleFrom", () => {
  it("makes URL handles", () => {
    expect(handleFrom("Café Dripper — FAQ!")).toBe("cafe-dripper-faq");
  });
});
