import type { Data, DataFields } from "../document";
import type { TerminalTemplate } from "../template";
import { BUTTON, CONFIRM, PICTURE, PROMPT, TITLE, choose, entries, fields, known, listOf, text, words } from "./parts";

/** The same thing from several sellers, with the lowest total first. */
export const priceComparison: TerminalTemplate = {
  template: "price_comparison",
  about: "Compare what one thing costs at up to 10 sellers. It adds up each total and puts the lowest first",
  data: fields({
    title: TITLE,
    prompt: PROMPT,
    image: PICTURE,
    currency: { type: "string", pattern: "^[A-Z]{3}$", description: "The three letters of the currency every amount is in, such as KES. Convert the others first, and say so in the prompt" },
    offers: listOf(fields({
      seller: text("Who sells it"),
      id: text("What you want back when it is chosen, such as an offer number. The seller when left out"),
      price: { type: "number", minimum: 0, description: "The price, without delivery" },
      delivery: { type: "number", minimum: 0, description: "What delivery costs. Leave it out when you don't know" },
      arrives: text("When it arrives, such as Friday"),
      detail: text("One line about this offer, such as Refurbished"),
      url: text("The https address of the offer"),
      read_at: text("When you read the price, such as 2026-12-26T09:00:00Z"),
    }, ["seller", "price"]), 10, "What each seller asks"),
    button: BUTTON,
    confirm: CONFIRM,
  }, ["title", "currency", "offers"]),
  document(data) {
    const money = amountsIn(data.currency);
    const offers = entries(data.offers).filter((offer) => words(offer.seller) && typeof offer.price === "number").sort((a, b) => total(a) - total(b));
    return known({
      title: data.title,
      prompt: data.prompt,
      tabs: offers.map((offer) => {
        const delivery = typeof offer.delivery === "number" ? offer.delivery : undefined;
        const lowest = offers.length > 1 && total(offer) === total(offers[0]!);
        return known({
          label: offer.seller,
          headline: known({ value: money(total(offer)), kind: "price", caption: delivery === undefined ? "without delivery" : "with delivery", tone: lowest ? "positive" : undefined }),
          summary: offer.detail,
          images: words(data.image) && [{ url: data.image }],
          facts: [
            ...(delivery === undefined ? [] : [{ name: "Price", value: money(offer.price as number) }, { name: "Delivery", value: delivery === 0 ? "Free" : money(delivery) }]),
            ...(words(offer.arrives) ? [{ name: "Arrives", value: offer.arrives }] : []),
          ],
          source: known({ url: offer.url, name: offer.seller, read_at: offer.read_at }),
          buttons: [choose(data, { value: words(offer.id) ?? offer.seller, style: lowest ? "primary" : undefined })],
        });
      }),
    });
  },
};

function total(offer: DataFields): number {
  return (offer.price as number) + (typeof offer.delivery === "number" ? offer.delivery : 0);
}

/** Writes amounts in a currency, without cents that are zero. */
function amountsIn(currency: Data): (amount: number) => string {
  const style = typeof currency === "string" && /^[A-Z]{3}$/.test(currency) ? { style: "currency", currency } as const : {};
  const whole = new Intl.NumberFormat("en", { ...style, minimumFractionDigits: 0 });
  const exact = new Intl.NumberFormat("en", style);
  return (amount) => (Number.isInteger(amount) ? whole : exact).format(amount);
}
