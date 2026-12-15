import test from "node:test";
import assert from "node:assert/strict";
import { emptyComposition, validateComposition, CompositionValidationError, type CompositionDocument } from "./composition.ts";

function fixture(): CompositionDocument {
  return { version: 1, sections: { beauty: { desktop: { width: 400, height: 500, items: {
    "fixture-one": { image: { x: 120, y: 120, width: 200, height: 100, rotation: 0, z: 2 }, label: { x: 20, y: 20, width: 150, height: 60, z: 3 } },
  } } } } };
}

test("composition keeps center-based images, independent labels, overlapping items and empty reset", () => {
  const document = fixture(), layout = document.sections.beauty!.desktop!;
  layout.items["fixture-two"] = structuredClone(layout.items["fixture-one"]);
  document.sections.inspiration = { mobile: { width: 280, height: 300, items: {} } };
  const validated = validateComposition(document);
  assert.deepEqual(validated, document);
  assert.notEqual(validated.sections.beauty!.desktop!.items, layout.items);
  assert.deepEqual(validateComposition(emptyComposition()), { version: 1, sections: {} });
});

test("composition accepts separately placed buttons while keeping old layouts valid", () => {
  const oldLayout = fixture();
  assert.equal(validateComposition(oldLayout).sections.beauty!.desktop!.items["fixture-one"].button, undefined);

  const document = fixture(), item = document.sections.beauty!.desktop!.items["fixture-one"];
  item.button = { x: 180, y: 80, width: 120, height: 55, z: 4 };
  assert.deepEqual(validateComposition(document), document);

  item.button.x = 281;
  assert.throws(() => validateComposition(document), CompositionValidationError);
});

test("rotated image AABB must fit the canvas, including exact quarter turns", () => {
  const document = fixture(), image = document.sections.beauty!.desktop!.items["fixture-one"].image;
  Object.assign(image, { x: 100, y: 50, width: 100, height: 200, rotation: 90 });
  assert.doesNotThrow(() => validateComposition(document));
  image.x = 99;
  assert.throws(() => validateComposition(document), CompositionValidationError);
  Object.assign(image, { x: 100, y: 100, width: 200, height: 200, rotation: 45 });
  assert.throws(() => validateComposition(document), /поворота/u);
  Object.assign(image, { x: 142, y: 142 });
  assert.doesNotThrow(() => validateComposition(document));
});

test("malformed numbers, dimensions, layers and label bounds are rejected", () => {
  const changes = [
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.width = 279; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.height = 40001; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.items["fixture-one"].image.x = NaN; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.items["fixture-one"].image.y = Infinity; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.items["fixture-one"].image.width = 15; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.items["fixture-one"].image.height = 2401; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.items["fixture-one"].image.rotation = -181; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.items["fixture-one"].image.z = 1001; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.items["fixture-one"].label.z = 0.5; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.items["fixture-one"].label.width = 49; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.items["fixture-one"].label.height = 15; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.items["fixture-one"].label.x = -1; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.items["fixture-one"].label.x = 300; },
    (d: CompositionDocument) => { d.sections.beauty!.desktop!.items["fixture-one"].label.y = 450; },
  ];
  for (const change of changes) { const document = fixture(); change(document); assert.throws(() => validateComposition(document), CompositionValidationError); }
  const nonnumber = fixture() as unknown as { sections: { beauty: { desktop: { width: unknown } } } };
  nonnumber.sections.beauty.desktop.width = "400";
  assert.throws(() => validateComposition(nonnumber), CompositionValidationError);
});

test("unknown fields, item identifiers, versions and oversized layouts fail closed", () => {
  for (const value of [null, [], { version: 2, sections: {} }, { version: 1, sections: { other: {} } }, { ...fixture(), secret: "not-allowed" }, { version: 1, sections: { home: { tablet: {} } } }]) assert.throws(() => validateComposition(value), CompositionValidationError);
  const document = fixture(), layout = document.sections.beauty!.desktop!;
  const placement = layout.items["fixture-one"];
  layout.items = { "invalid/id": placement };
  assert.throws(() => validateComposition(document), CompositionValidationError);
  layout.items = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`fixture-${i}`, placement]));
  assert.doesNotThrow(() => validateComposition(document));
  layout.items["fixture-overflow"] = placement;
  assert.throws(() => validateComposition(document), CompositionValidationError);
});
