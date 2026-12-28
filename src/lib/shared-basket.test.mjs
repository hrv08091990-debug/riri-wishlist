import assert from "node:assert/strict";
import test from "node:test";
import { sharedWildberriesBasketUrl } from "./shared-basket.ts";

test("recognizes a Wildberries shared basket", () => {
  assert.equal(
    sharedWildberriesBasketUrl("https://www.wildberries.ru/basket?shareId=p3yt2rgunp"),
    "https://www.wildberries.ru/basket?shareId=p3yt2rgunp",
  );
});

test("does not offer Buy for unrelated or unsafe links", () => {
  for (const url of [
    "https://www.wildberries.ru/catalog/123/detail.aspx",
    "https://www.wildberries.ru/basket",
    "https://wildberries.ru.evil.example/basket?shareId=jsfcavrbog",
    "javascript:alert(1)",
  ]) assert.equal(sharedWildberriesBasketUrl(url), null);
});
