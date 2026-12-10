export type CompactMeasure = { id: string; width: number; height: number; labelWidth: number; labelHeight: number; hero?: boolean };
export type CompactBox = { x: number; y: number; width: number; height: number };
export type CompactGroup = { image: CompactBox; label: CompactBox };

/** Pack complete, touching groups; captions never have to compete for another item's space. */
export function packCompactGroups(width: number, measures: CompactMeasure[], variant = 0): { height: number; items: Record<string, CompactGroup> } {
  const mobile = width <= 480;
  const columns = mobile ? 2 : Math.max(2, Math.floor(width / 190));
  const gutter = mobile ? 6 : 12;
  const cell = (width - gutter * (columns - 1)) / columns;
  const bottoms = Array.from({ length: columns }, (_, index) => index === 0 ? 4 : 15 + (index % 2) * 9);
  const items: Record<string, CompactGroup> = {};
  for (const [index, measure] of measures.entries()) {
    const hero = Boolean(measure.hero);
    const column = hero ? 0 : bottoms.indexOf(Math.min(...bottoms));
    const start = hero ? Math.max(...bottoms) + 2 : bottoms[column];
    const available = hero ? width : cell;
    const left = hero ? 0 : column * (cell + gutter);
    const labelWidth = Math.min(measure.labelWidth, available - 4);
    const fit = Math.min(1, (available - 4) / measure.width);
    const imageWidth = measure.width * fit, imageHeight = measure.height * fit;
    const turn = (index + variant) % 4;
    const shift = hero ? 0 : [-7, 6, 2, -3][turn];
    const pictureX = Math.max(left + 2, Math.min(left + available - imageWidth - 2, left + (available - imageWidth) / 2 + shift));
    const labelX = Math.max(left + 2, Math.min(left + available - labelWidth - 2, pictureX + (imageWidth - labelWidth) / 2 - shift));
    // At most eight pixels of copy cross the object's edge; every group is connected.
    const contact = Math.min(8, imageHeight * .12);
    const copyAbove = !hero && turn === 1;
    const pictureY = copyAbove ? start + measure.labelHeight - contact : start;
    const labelY = copyAbove ? start : start + imageHeight - contact;
    const image = { x: pictureX, y: pictureY, width: imageWidth, height: imageHeight };
    const label = { x: labelX, y: labelY, width: labelWidth, height: measure.labelHeight };
    items[measure.id] = { image, label };
    const end = Math.max(image.y + image.height, label.y + label.height) + (mobile ? 5 : 8);
    if (hero) bottoms.fill(end);
    else bottoms[column] = end;
  }
  return { height: Math.max(100, Math.ceil(Math.max(...bottoms) + 2)), items };
}
