import assert from "node:assert/strict";
import test from "node:test";
import { categoryKey, clampImage, clampLabel, cloneLayout, imageBounds, moveSelection, moveSelections, normalizeLayout, parseComposition, resizeCanvas, resolveLabelHeights, rotateImage, scaleImage, updateItemButton, updateItemImage, updateItemLabel } from "./free-composition.ts";
import { validateComposition } from "../../supabase/functions/wishlist-api/_shared/composition.ts";

const item = () => ({ image: { x: 240, y: 220, width: 200, height: 100, rotation: 0, z: 2 }, label: { x: 160, y: 260, width: 200, height: 90, z: 3 } });
const splitItem = () => ({ ...item(), label: { x: 160, y: 260, width: 200, height: 40, z: 3 }, button: { x: 160, y: 300, width: 130, height: 44, z: 4 } });
const layout = () => ({ width: 800, height: 1000, items: { first: item(), second: { image: { x: 600, y: 550, width: 100, height: 200, rotation: 30, z: 4 }, label: { x: 500, y: 650, width: 220, height: 100, z: 5 } } } });
const document = value => ({ version: 1, sections: { beauty: { desktop: value } } });
const close = (actual, expected, tolerance = 1e-8) => assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should equal ${expected}`);
const within = (value) => {
  assert.ok(parseComposition(document(value)));
  assert.deepEqual(validateComposition(document(value)), document(value));
};

test("category keys and deep copies keep independent placement objects", () => {
  assert.equal(categoryKey(" БЬЮТИ "), "beauty");
  assert.equal(categoryKey("Вдохновение"), "inspiration");
  assert.equal(categoryKey("Дом"), "home");
  assert.equal(categoryKey("inspiration"), "inspiration");
  const original = layout(), copy = cloneLayout(original);
  assert.deepEqual(copy, original);
  copy.items.first.image.x += 10;
  copy.items.first.label.y += 10;
  assert.equal(original.items.first.image.x, 240);
  assert.equal(original.items.first.label.y, 260);
});

test("rotated AABB uses image centre and contains the complete rotated object", () => {
  const original = item().image;
  assert.deepEqual(imageBounds(original), { x: 140, y: 170, left: 140, top: 170, right: 340, bottom: 270, width: 200, height: 100 });
  const bounds = imageBounds({ ...original, rotation: 90 });
  close(bounds.width, 100); close(bounds.height, 200);
  close(bounds.left, 190); close(bounds.top, 120);
  const diagonal = imageBounds({ ...original, rotation: 45 });
  close(diagonal.width, 300 / Math.sqrt(2));
  close(diagonal.height, 300 / Math.sqrt(2));
});

test("clamp scales a rotated image proportionally before clamping its centre", () => {
  const source = { x: -200, y: 9000, width: 1200, height: 600, rotation: 45, z: 2000 };
  const result = clampImage(source, 300, 240);
  close(result.width / result.height, 2);
  assert.equal(result.z, 1000);
  const bounds = imageBounds(result);
  assert.ok(bounds.left >= -1e-6 && bounds.right <= 300 + 1e-6);
  assert.ok(bounds.top >= -1e-6 && bounds.bottom <= 240 + 1e-6);
  assert.equal(source.width, 1200);
});

test("clamp normalizes angle, label limits and z without mutating input", () => {
  const image = clampImage({ ...item().image, rotation: 810, z: -9 }, 800, 1000);
  assert.equal(image.rotation, 90); assert.equal(image.z, 0);
  const label = clampLabel({ x: -99, y: 900, width: 1800, height: 3000, z: 1.6 }, 300, 200);
  assert.deepEqual(label, { x: 0, y: 0, width: 300, height: 200, z: 2 });
  assert.throws(() => clampImage({ ...item().image, width: 2400, height: 16, rotation: 0 }, 280, 100), RangeError);
  assert.throws(() => clampLabel({ ...item().label, x: Number.NaN }, 800, 1000), RangeError);
});

test("movement edits only the chosen part, stays in the canvas and is immutable", () => {
  const original = layout();
  const moved = moveSelection(original, { itemId: "first", part: "image" }, -900, 2000);
  assert.equal(moved.items.first.image.x, 100);
  assert.equal(moved.items.first.image.y, 950);
  assert.deepEqual(moved.items.first.label, original.items.first.label);
  assert.deepEqual(moved.items.second, original.items.second);
  assert.equal(original.items.first.image.x, 240);
  const labelMoved = moveSelection(original, { itemId: "first", part: "label" }, 9000, -900);
  assert.equal(labelMoved.items.first.label.x, 600);
  assert.equal(labelMoved.items.first.label.y, 0);
  assert.deepEqual(labelMoved.items.first.image, original.items.first.image);
  within(moved); within(labelMoved);
});

test("optional button placement preserves old documents and moves independently", () => {
  const legacy = layout();
  assert.deepEqual(parseComposition(document(legacy)), document(legacy));
  assert.deepEqual(validateComposition(document(legacy)), document(legacy));
  const original = layout();
  original.items.first = splitItem();
  within(original);
  const cloned = cloneLayout(original);
  cloned.items.first.button.y += 10;
  assert.equal(original.items.first.button.y, 300);
  const moved = moveSelection(original, { itemId: "first", part: "button" }, 20, -30);
  assert.equal(moved.items.first.button.x, 180);
  assert.equal(moved.items.first.button.y, 270);
  assert.deepEqual(moved.items.first.label, original.items.first.label);
  assert.deepEqual(moved.items.first.image, original.items.first.image);
  const edited = updateItemButton(original, "first", { z: 12 });
  assert.equal(edited.items.first.button.z, 12);
  assert.deepEqual(updateItemButton(legacy, "first", { x: 20 }), legacy);
  const resized = resizeCanvas(original, 800, 320);
  assert.equal(resized.items.first.button.y, 276);
  within(moved); within(edited); within(resized);
});

test("multi-selection uses one shared bounded delta and preserves spacing", () => {
  const original = layout();
  original.items.first = splitItem();
  const selection = [
    { itemId: "first", part: "image" },
    { itemId: "first", part: "button" },
    { itemId: "second", part: "label" },
    { itemId: "first", part: "image" },
  ];
  const moved = moveSelections(original, selection, 900, -900);
  assert.equal(moved.items.first.image.x - original.items.first.image.x, 80);
  assert.equal(moved.items.first.button.x - original.items.first.button.x, 80);
  assert.equal(moved.items.second.label.x - original.items.second.label.x, 80);
  assert.equal(moved.items.first.image.y - original.items.first.image.y, -170);
  assert.equal(moved.items.first.button.y - original.items.first.button.y, -170);
  assert.equal(moved.items.second.label.y - original.items.second.label.y, -170);
  assert.deepEqual(moved.items.first.label, original.items.first.label);
  assert.deepEqual(moved.items.second.image, original.items.second.image);
  assert.deepEqual(original.items.first, splitItem());
  within(moved);
});

test("scale and rotation preserve aspect ratio and use an absolute angle", () => {
  const original = layout();
  const scaled = scaleImage(original, "first", 2);
  assert.equal(scaled.items.first.image.width, 400);
  assert.equal(scaled.items.first.image.height, 200);
  assert.equal(scaled.items.first.image.x, original.items.first.image.x);
  const small = scaleImage(original, "first", 0.00001);
  assert.equal(small.items.first.image.height, 16);
  assert.equal(small.items.first.image.width, 32);
  const rotated = rotateImage(rotateImage(original, "first", 25), "first", 40);
  assert.equal(rotated.items.first.image.rotation, 40);
  assert.deepEqual(rotated.items.first.label, original.items.first.label);
  within(scaled); within(small); within(rotated);
});

test("invalid numeric UI edits and missing selections are safe immutable no-ops", () => {
  const original = layout();
  for (const result of [
    updateItemImage(original, "first", { x: NaN }),
    updateItemLabel(original, "first", { height: Infinity }),
    scaleImage(original, "first", -1),
    rotateImage(original, "first", Infinity),
    moveSelection(original, null, 2, 4),
    moveSelection(original, { itemId: "missing", part: "image" }, 2, 4),
    moveSelection(original, { itemId: "first", part: "image" }, Infinity, 4),
    resizeCanvas(original, NaN, 400),
  ]) {
    assert.deepEqual(result, original);
    assert.notEqual(result, original);
  }
});

test("canvas height resize clamps all parts without scaling width proportions", () => {
  const original = layout();
  const result = resizeCanvas(original, 800, 400);
  assert.equal(result.width, 800); assert.equal(result.height, 400);
  assert.equal(result.items.first.image.width, original.items.first.image.width);
  assert.equal(result.items.first.image.x, original.items.first.image.x);
  assert.ok(imageBounds(result.items.second.image).bottom <= 400 + 1e-6);
  assert.equal(result.items.second.label.y, 300);
  assert.equal(original.height, 1000);
  within(result);
  const limited = resizeCanvas({ width: 800, height: 1000, items: {} }, 1, 90000);
  assert.deepEqual(limited, { width: 280, height: 40000, items: {} });
});

test("parser and backend agree on valid documents and preserve separate breakpoints", () => {
  const source = { version: 1, sections: { beauty: { desktop: layout(), mobile: { width: 320, height: 400, items: {} } }, home: {} } };
  const parsed = parseComposition(source);
  assert.deepEqual(parsed, source);
  assert.deepEqual(validateComposition(parsed), source);
  parsed.sections.beauty.desktop.items.first.image.x += 10;
  assert.equal(source.sections.beauty.desktop.items.first.image.x, 240);
  assert.deepEqual(parseComposition({ version: 1, sections: {} }), { version: 1, sections: {} });
});

test("parser rejects entire malformed document including out-of-bounds rotations", () => {
  const invalid = [null, [], { version: 2, sections: {} }, { version: 1, sections: { unknown: {} } }, { version: 1, sections: { home: { tablet: layout() } } }];
  const changes = [
    value => { value.width = 279; },
    value => { value.height = 40001; },
    value => { value.items.first.image.x = Infinity; },
    value => { value.items.first.image.width = 15; },
    value => { value.items.first.image.z = 1001; },
    value => { value.items.first.image.z = 1.5; },
    value => { value.items.first.image.rotation = 181; },
    value => { value.items.first.image = { x: 100, y: 100, width: 200, height: 200, rotation: 45, z: 1 }; },
    value => { value.items.first.label.width = 49; },
    value => { value.items.first.label.y = 990; },
    value => { value.items.first.label.color = "red"; },
    value => { value.items.first.button = { ...splitItem().button, x: -1 }; },
    value => { value.items.first.button = { ...splitItem().button, y: 980 }; },
    value => { value.items.first.button = { ...splitItem().button, z: 1.5 }; },
    value => { value.items.first.button = { ...splitItem().button, color: "red" }; },
    value => { value.items["bad/id"] = item(); },
    value => { value.items = Object.fromEntries(Array.from({ length: 301 }, (_, index) => [String(index), item()])); },
  ];
  for (const change of changes) { const value = layout(); change(value); invalid.push(document(value)); }
  for (const value of invalid) {
    assert.equal(parseComposition(value), null);
    assert.throws(() => validateComposition(value));
  }
});

test("normalization clamps finite placements but rejects malformed or impossible geometry", () => {
  const source = layout();
  source.items.first.image.x = -100;
  source.items.first.image.rotation = 450;
  source.items.first.label.y = 9000;
  assert.equal(parseComposition(document(source)), null);
  const result = normalizeLayout(source);
  assert.ok(result);
  assert.equal(result.items.first.image.rotation, 90);
  assert.equal(result.items.first.label.y, 910);
  within(result);
  assert.equal(source.items.first.image.x, -100);
  assert.equal(normalizeLayout({ ...source, width: NaN }), null);
  const impossible = { width: 280, height: 100, items: { first: { ...item(), image: { ...item().image, width: 2400, height: 16 } } } };
  assert.equal(normalizeLayout(impossible), null);
});

test("generated edit sequence always produces backend-valid geometry", () => {
  let result = layout();
  for (let index = 0; index < 120; index += 1) {
    const id = index % 2 ? "first" : "second";
    result = moveSelection(result, { itemId: id, part: index % 3 ? "image" : "label" }, Math.sin(index) * 1800, Math.cos(index) * 1500);
    result = rotateImage(result, id, index * 37);
    result = scaleImage(result, id, index % 4 ? 1.18 : 0.65);
    result = resizeCanvas(result, 280 + (index % 8) * 170, 100 + (index % 9) * 130);
    within(result);
  }
});

test("measured captions extend the section while preserving saved artwork and positions", () => {
  const original = layout();
  const before = structuredClone(original);
  const result = resolveLabelHeights(original, { second: 420.25 });
  assert.equal(result.height, 1071);
  assert.equal(result.items.second.label.height, 421);
  assert.equal(result.items.second.label.y, original.items.second.label.y);
  assert.deepEqual(result.items.first, original.items.first);
  assert.deepEqual(result.items.second.image, original.items.second.image);
  assert.deepEqual(original, before);
  within(result);
});

test("caption measurement ignores unknown, invalid, smaller or immaterial changes", () => {
  const original = layout();
  for (const heights of [{}, { missing: 900 }, { first: NaN }, { first: Infinity }, { first: -1 }, { first: 70 }, { first: 90.25 }]) assert.equal(resolveLabelHeights(original, heights), original);
});

test("caption bounds stay valid at maximum canvas height", () => {
  const original = layout();
  original.height = 40000;
  original.items.first.label.y = 39910;
  const result = resolveLabelHeights(original, { first: 301 });
  assert.equal(result.height, 40000);
  assert.equal(result.items.first.label.y, 39699);
  assert.equal(result.items.first.label.y + result.items.first.label.height, 40000);
  assert.deepEqual(result.items.first.image, original.items.first.image);
  within(result);
});
