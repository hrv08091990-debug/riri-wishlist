export const COLLECTION_CATEGORIES = ["Бьюти", "Вдохновение", "Дом"] as const;
export type CollectionCategory = typeof COLLECTION_CATEGORIES[number];

export function collectionCategory(category: string, title = ""): CollectionCategory {
  const value = `${category} ${title}`.normalize("NFKC").toLowerCase().replace(/ё/g, "е");
  if (/впечатл|проживан|загород.*комплекс|комплекс.*отдых|отель|гостиниц|термальн|ретрит|\bretreat\b|\bresort\b/.test(value)) return "Вдохновение";
  if (/дом|интерьер|диффуз|посуда|свеч|ваза|керамик|фарфор|ванная|ванной|подушк|постель|одеял|плед|bathroom|ceramic|porcelain|pillow|bedding|duvet/.test(value) || category.trim().toLowerCase() === "сон") return "Дом";
  if (/вдохнов|книг|чтени|рукодел|вязани|вяза|крюч|спиц|хобби|кубик|рубик|для души|пряжа|вышив|головолом|шахмат|настольн|пазл|наушник|плейст|playstation|headphones?|earbuds?|airpods?|gamepad|джойстик|приставк|nintendo|xbox|\bbook|reader|kindle|knit|crochet|puzzle|chess/.test(value)) return "Вдохновение";
  return "Бьюти";
}
