import assert from "node:assert/strict";
import test from "node:test";
import { packCompactGroups } from "./compact-composition.ts";

const overlap = (a, b) => Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x) && Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y);
const measurements = Array.from({ length: 19 }, (_, index) => ({ id: String(index), width: 76 + index % 4 * 13, height: 72 + index % 3 * 9, labelWidth: 120, labelHeight: 55 + index % 5 * 18 }));

test("phone packing keeps every long caption touching its own image and outside other groups", () => {
  for (const width of [260, 280, 320, 390, 440]) {
    const result = packCompactGroups(width, measurements);
    const groups = Object.values(result.items);
    for (const [index, group] of groups.entries()) {
      assert.ok(overlap(group.image, group.label), "image and caption must share an edge");
      for (const box of Object.values(group)) {
        assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1e-6 && box.y + box.height <= result.height);
      }
      for (const other of groups.slice(index + 1)) {
        assert.ok(!overlap(group.label, other.label), "reservation controls cannot overlap");
        assert.ok(!overlap(group.label, other.image), "caption must not attach to the next picture");
        assert.ok(!overlap(group.image, other.label));
      }
    }
    assert.ok(groups[0].image.y !== groups[1].image.y, "phone layout uses staggered heights");
    assert.ok(result.height < 2100, "nineteen groups fit a compact phone collection");
  }
});

test("standalone hero starts after both columns and keeps its label attached", () => {
  const result = packCompactGroups(320, [...measurements.slice(0, 5), { id: "hero", width: 230, height: 150, labelWidth: 205, labelHeight: 72, hero: true }, ...measurements.slice(5, 7)]);
  const hero = result.items.hero;
  assert.ok(overlap(hero.image, hero.label));
  for (const item of Object.values(result.items).filter(item => item !== hero)) {
    assert.ok(!overlap(hero.label, item.label));
    assert.ok(!overlap(hero.image, item.label));
  }
});
