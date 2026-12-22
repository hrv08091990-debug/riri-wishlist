import test from "node:test";
import assert from "node:assert/strict";
import { safeFetchProduct, WildberriesImportError } from "./product-import.ts";

const source = "https://example.test/fixture?variant=selected";
function html(product: Record<string, unknown>, extra = "") {
  return `<html><head><title>Fixture product</title><script type="application/ld+json">${JSON.stringify({ "@type": "Product", name: "Fixture product", ...product })}</script>${extra}</head><body>Fixture product</body></html>`;
}
function responder(document: string) { return new Response(document, { status: 200, headers: { "Content-Type": "text/html" } }); }

test("Wildberries catalog import reads the matching CDN card when the shop page is blocked", async context => {
  const requested: string[] = [];
  context.mock.method(globalThis, "fetch", async input => {
    requested.push(String(input));
    return new Response(JSON.stringify({
      nm_id: 180794888,
      imt_name: "Пижама тёплая фланелевая",
      description: "Рубашка и брюки из хлопка",
      selling: { brand_name: "Graymoon" },
      options: [{ name: "Цвет", value: "молочный; бежевый" }],
      media: { photo_count: 26 },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  const productUrl = "https://www.wildberries.ru/catalog/180794888/detail.aspx?targetUrl=SN";
  const draft = await safeFetchProduct(productUrl);
  assert.deepEqual(requested, ["https://basket-12.wbbasket.ru/vol1807/part180794/180794888/info/ru/card.json"]);
  assert.equal(draft.title, "Пижама тёплая фланелевая");
  assert.equal(draft.brand, "Graymoon");
  assert.equal(draft.color, "молочный; бежевый");
  assert.equal(draft.imageUrl, "https://basket-12.wbbasket.ru/vol1807/part180794/180794888/images/big/1.webp");
  assert.equal(draft.sourceUrl, productUrl);
  assert.equal(draft.priceExact, null);
});

test("Wildberries import offers manual entry when the CDN and shop page both fail", async context => {
  const requested: string[] = [];
  context.mock.method(globalThis, "fetch", async input => {
    requested.push(String(input));
    return new Response("blocked", { status: requested.length === 1 ? 404 : 498 });
  });
  await assert.rejects(() => safeFetchProduct("https://www.wildberries.ru/catalog/180794888/detail.aspx"), WildberriesImportError);
  assert.deepEqual(requested, [
    "https://basket-12.wbbasket.ru/vol1807/part180794/180794888/info/ru/card.json",
    "https://www.wildberries.ru/catalog/180794888/detail.aspx",
  ]);
});

test("current Offer beats regular/component prices and stays one full set without cart arithmetic", async context => {
  context.mock.method(globalThis, "fetch", async () => responder(html({ name: "Fixture set of five", numberOfItems: 5, basketSum: 4497, quantity: 3, offers: { "@type": "Offer", price: 1499, priceCurrency: "RUB", priceSpecification: [{ "@type": "PriceSpecification", priceType: "ListPrice", price: 4999 }, { "@type": "UnitPriceSpecification", price: 299, referenceQuantity: { value: 1, unitCode: "C62" } }] } })));
  const draft = await safeFetchProduct(source);
  assert.equal(draft.priceExact, 1499);
  assert.equal(draft.priceBasis, "current"); assert.equal(draft.currentPriceConfirmed, true); assert.equal(draft.unitPriceConfirmed, true);
  assert.equal(draft.regularPriceConfirmed, false); assert.equal(draft.priceNote, null);
  assert.equal(draft.sourceUrl, source);
});

test("explicit discounted metadata preserves its exact eligibility note instead of a list price", async context => {
  context.mock.method(globalThis, "fetch", async () => responder(html({ offers: { "@type": "Offer", price: 1499, priceCurrency: "RUB" } }, '<meta property="product:regular_price:amount" content="2999"><meta property="product:sale_price:amount" content="899"><meta property="product:sale_price:currency" content="RUB"><meta property="product:sale_price:condition" content="новым клиентам">')));
  const draft = await safeFetchProduct(source);
  assert.equal(draft.priceExact, 899); assert.equal(draft.currentPriceConfirmed, true); assert.equal(draft.priceNote, "новым клиентам");
});

test("conditional current price needs an attached recognized source note; ambiguous eligibility is skipped", async context => {
  let document = html({ offers: { "@type": "Offer", price: 899, priceCurrency: "RUB", priceCondition: "при авторизации" } });
  context.mock.method(globalThis, "fetch", async () => responder(document));
  const known = await safeFetchProduct(source);
  assert.equal(known.priceExact, 899); assert.equal(known.priceNote, "при авторизации");
  document = html({ offers: { "@type": "Offer", price: 799, priceCurrency: "RUB", validForMemberTier: { name: "Unparsed tier" } } });
  const unknown = await safeFetchProduct(source);
  assert.equal(unknown.priceExact, null); assert.equal(unknown.currentPriceConfirmed, false);
  document = html({ offers: { "@type": "Offer", price: 699, priceCurrency: "RUB" } }).replace("<body>", "<body>Цена с Пэй. ");
  const unattached = await safeFetchProduct(source);
  assert.equal(unattached.priceExact, null); assert.equal(unattached.currentPriceConfirmed, false);
});

test("list-only, aggregate/variant ranges and unconfirmed currency never become current unit prices", async context => {
  let document = "";
  context.mock.method(globalThis, "fetch", async () => responder(document));
  for (const offers of [
    { "@type": "Offer", price: 2999, priceType: "ListPrice", priceCurrency: "RUB" },
    { "@type": "AggregateOffer", lowPrice: 99, highPrice: 999, priceCurrency: "RUB" },
    [{ "@type": "Offer", price: 799, priceCurrency: "RUB", url: "https://example.test/other-a" }, { "@type": "Offer", price: 899, priceCurrency: "RUB", url: "https://example.test/other-b" }],
    { "@type": "Offer", price: 999 },
    { "@type": "Offer", price: 20, priceCurrency: "USD" },
  ]) {
    document = html({ offers, basketSum: 5000 });
    const draft = await safeFetchProduct(source);
    assert.equal(draft.priceExact, null); assert.equal(draft.currentPriceConfirmed, false); assert.equal(draft.unitPriceConfirmed, false);
  }
  document = '<title>Fixture basket</title><script type="application/ld+json">' + JSON.stringify([
    { "@type": "Product", name: "Fixture A", offers: { "@type": "Offer", price: 99, priceCurrency: "RUB" } },
    { "@type": "Product", name: "Fixture B", offers: { "@type": "Offer", price: 199, priceCurrency: "RUB" } },
  ]) + '</script>';
  assert.equal((await safeFetchProduct(source)).priceExact, null);
});
