import type { TerminalTemplate } from "../template";
import { BUTTON, CONFIRM, FACTS, PICTURE, PROMPT, SOURCE, TITLE, choose, entries, factNames, factOf, fields, flag, known, listOf, text, words } from "./parts";

/** A few products side by side, described by the same facts, and one to choose. */
export const productComparison: TerminalTemplate = {
  template: "product_comparison",
  about: "Compare up to 6 products side by side, so that the person can choose one",
  data: fields({
    title: TITLE,
    prompt: PROMPT,
    products: listOf(fields({
      name: text("What it is called"),
      id: text("What you want back when it is chosen, such as a product number. The name when left out"),
      price: text("With its currency, such as KES 14,500"),
      summary: text("One line about it"),
      image: PICTURE,
      facts: FACTS,
      source: SOURCE,
      recommended: flag("The one you would choose"),
    }, ["name"]), 6, "The products, the one you would choose first"),
    button: BUTTON,
    confirm: CONFIRM,
  }, ["title", "products"]),
  document(data) {
    const products = entries(data.products);
    const names = factNames(products);
    return known({
      title: data.title,
      prompt: data.prompt,
      layout: "compare",
      tabs: products.filter((product) => words(product.name)).map((product) => known({
        label: product.name,
        headline: words(product.price) && { value: product.price, kind: "price" },
        summary: product.summary,
        images: words(product.image) && [{ url: product.image, alt: product.name }],
        facts: names.flatMap((name) => factOf(product, name) ? [{ name, value: factOf(product, name) }] : []),
        source: product.source,
        buttons: [choose(data, { value: words(product.id) ?? product.name, style: product.recommended === true ? "primary" : undefined })],
      })),
    });
  },
};
