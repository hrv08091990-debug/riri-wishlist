type ComposableWish = { title: string; category: string; brand?: string | null };
type Family = "jewels" | "bracelets" | "perfume" | "care" | "accessories" | "personal" | "books" | "craft" | "mindful" | "digital" | "experiences" | "inspiration" | "home-fragrance" | "ceramics" | "sleep" | "home";
export type EditorialLayout = "cluster" | "hero";

export type EditorialScene<T> = {
  key: string;
  family: Family;
  label: string;
  layout: EditorialLayout;
  heroKind?: "experience" | "entertainment";
  mirror: boolean;
  items: T[];
};

function familyOf(item: ComposableWish, rubric: string): Family {
  const text = `${item.title} ${item.category} ${item.brand ?? ""}`.normalize("NFKC").toLowerCase().replace(/ё/g, "е");
  if (rubric === "Дом") {
    if (/подушк|постель|одеял|плед|товары для сна|pillow|bedding|duvet|blanket/.test(text)) return "sleep";
    if (/керамик|фарфор|ваза|ванная|ванной|ванную|bathroom|bath set|ceramic|vase|porcelain/.test(text)) return "ceramics";
    if (/диффуз|аромат|свеч|diffuser|aroma|scent|candle/.test(text)) return "home-fragrance";
    return "home";
  }
  if (rubric === "Вдохновение") {
    if (/впечатл|проживан|загород|отдых|отель|гостиниц|термальн|спа|\bspa\b|hotel|retreat|resort|weekend/.test(text)) return "experiences";
    if (/наушник|плейст|playstation|headphones?|earbuds?|airpods?|gamepad|джойстик|приставк|nintendo|xbox/.test(text)) return "digital";
    if (/книг|чтени|роман|\bbook|reader|kindle|ebook/.test(text)) return "books";
    if (/вяза|вязани|рукодел|пряж|крюч|спиц|вышив|knit|crochet|yarn|embroid|craft/.test(text)) return "craft";
    if (/кубик|рубик|головолом|шахмат|настольн|пазл|puzzle|rubik|chess|board\s*game/.test(text)) return "mindful";
    if (/комплекс/.test(text)) return "experiences";
    return "inspiration";
  }
  if (/браслет/.test(text)) return "bracelets";
  if (/кольц|серьг|брошь|брош|подвес|кулон|ожерель|цепочк/.test(text)) return "jewels";
  if (/крем|сыворот|флюид|лосьон|тоник|шампун|бальзам|маск[аиу]|уход|стайлер|фен|выпрямител|брашинг|помад|пудр|тушь|румян|хайлайтер|палетк|hair\s*dryer|haircare|skincare|skin\s*care|serum|cream|lotion|toner|cleanser|airwrap|supersonic|styler|lipstick|mascara|makeup|dyson/.test(text)) return "care";
  if (/парфюм|духи|туалетн.*вод|perfume|parfum|fragrance|eau\s*de|cologne|aroma|byredo|diptyque|montale|mancera|kilian|xerjoff|amouage|escentric/.test(text)) return "perfume";
  if (/чехол|сумк|клатч|кошел|рюкзак|косметичк|футляр|\bcase\b|handbag|wallet|pouch|accessor/.test(text)) return "accessories";
  return "personal";
}

const labels: Record<Family, string> = {
  jewels: "Кольца, серьги и броши",
  bracelets: "Браслеты",
  perfume: "Парфюмерия",
  care: "Уход и бьюти-техника",
  accessories: "Личные аксессуары",
  personal: "Для себя",
  books: "Книги и чтение",
  craft: "Вязание и рукоделие",
  mindful: "Интеллектуальные увлечения",
  digital: "Электронные развлечения",
  experiences: "Впечатления и отдых",
  inspiration: "Увлечения",
  "home-fragrance": "Ароматы для дома",
  ceramics: "Керамика и принадлежности для ванной",
  sleep: "Для сна",
  home: "Для дома",
};

type SemanticGroup<T> = { families: Family[]; items: T[] };

const BEAUTY_ORDER: Family[] = ["jewels", "bracelets", "perfume", "care", "accessories", "personal"];

function heroKindOf(item: ComposableWish, rubric: string, family: Family): EditorialScene<ComposableWish>["heroKind"] {
  if (family === "experiences") return "experience";
  if (rubric !== "Вдохновение") return undefined;
  const text = `${item.title} ${item.category} ${item.brand ?? ""}`.normalize("NFKC").toLowerCase().replace(/ё/g, "е");
  const console = /playstation|плейст|\bps[3456]\b|xbox|nintendo\s*(switch|wii)|игровая\s+(приставка|консоль)|gaming\s*console|game\s*console/.test(text);
  const accessory = /(геймпад|джойстик|наушник|headphones?|gamepad|controller)\s+(для|for)/.test(text);
  return console && !accessory ? "entertainment" : undefined;
}

function relatedBeautyGroups<T>(groups: SemanticGroup<T>[]): SemanticGroup<T>[] {
  const merged = groups.map(group => ({ families: [...group.families], items: [...group.items] }));
  const jewelry = (family: Family) => family === "jewels" || family === "bracelets";
  while (merged.length > 1) {
    const smallIndex = merged.findIndex(group => group.items.length < 3);
    if (smallIndex < 0) break;
    const small = merged[smallIndex];
    let neighborIndex = -1;
    let bestScore = Infinity;
    for (let index = 0; index < merged.length; index += 1) {
      if (index === smallIndex) continue;
      const neighbor = merged[index];
      const sameArea = small.families.some(first => neighbor.families.some(second => jewelry(first) === jewelry(second)));
      const score = (sameArea ? 0 : 100) + Math.abs(index - smallIndex) * 10 + (small.items.length + neighbor.items.length > 6 ? 5 : 0);
      if (score < bestScore) {
        bestScore = score;
        neighborIndex = index;
      }
    }
    const first = Math.min(smallIndex, neighborIndex);
    const second = Math.max(smallIndex, neighborIndex);
    merged[first] = {
      families: [...merged[first].families, ...merged[second].families],
      items: [...merged[first].items, ...merged[second].items],
    };
    merged.splice(second, 1);
  }
  return merged;
}

function groupPresentation<T>(group: SemanticGroup<T>): { family: Family; label: string } {
  if (group.families.length === 1) {
    const family = group.families[0];
    return { family, label: labels[family] };
  }
  if (group.families.every(family => family === "jewels" || family === "bracelets")) {
    return { family: "jewels", label: "Украшения" };
  }
  if (group.families.every(family => family === "care" || family === "accessories" || family === "personal")) {
    return { family: "personal", label: "Уход и личные аксессуары" };
  }
  return { family: "personal", label: labels.personal };
}

function balancedChunks<T>(items: T[]): T[][] {
  if (!items.length) return [];
  const count = Math.ceil(items.length / 6);
  const size = Math.floor(items.length / count);
  const extra = items.length % count;
  const chunks: T[][] = [];
  let offset = 0;
  for (let index = 0; index < count; index += 1) {
    const length = size + (index < extra ? 1 : 0);
    chunks.push(items.slice(offset, offset + length));
    offset += length;
  }
  return chunks;
}

export function createEditorialScenes<T extends ComposableWish>(items: T[], rubric: string): EditorialScene<T>[] {
  const byFamily = new Map<Family, T[]>();
  const regular: T[] = [];
  const heroes: { item: T; family: Family; kind: NonNullable<EditorialScene<T>["heroKind"]> }[] = [];
  for (const item of items) {
    const family = familyOf(item, rubric);
    const heroKind = heroKindOf(item, rubric, family);
    if (heroKind) {
      heroes.push({ item, family, kind: heroKind });
    } else {
      regular.push(item);
      byFamily.set(family, [...(byFamily.get(family) ?? []), item]);
    }
  }

  const groups: SemanticGroup<T>[] = rubric === "Дом"
    ? [{ families: ["home"], items: regular }]
    : rubric === "Вдохновение"
      ? [{ families: ["inspiration"], items: regular }]
      : relatedBeautyGroups(BEAUTY_ORDER.filter(family => byFamily.has(family)).map(family => ({ families: [family], items: byFamily.get(family)! })));
  const result: EditorialScene<T>[] = [];
  for (const group of groups) {
    const presentation = groupPresentation(group);
    balancedChunks(group.items).forEach((chunk, index) => {
      result.push({
        key: `${group.families.join("+")}-${index}`,
        ...presentation,
        layout: "cluster",
        mirror: result.length % 2 === 1,
        items: chunk,
      });
    });
  }
  for (const kind of ["entertainment", "experience"] as const) {
    heroes.filter(hero => hero.kind === kind).forEach(({ item, family }, index) => {
      result.push({
        key: `hero-${kind}-${index}`,
        family,
        label: labels[family],
        layout: "hero",
        heroKind: kind,
        mirror: result.length % 2 === 1,
        items: [item],
      });
    });
  }
  return result;
}
