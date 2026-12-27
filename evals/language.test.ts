import { describe, expect, it } from "vitest";
import {
  FREQUENT_WORDS,
  LANGUAGES,
  TELLING_LETTERS,
  findLanguage,
  type Language,
} from "./language";

// US-19b2 AC2: the language of a reply, from letters and frequent words.

const NAMES = [
  "The Glass Orchard",
  "Salt and Iron",
  "Two Chairs, One Window",
  "The Cartographer's Daughter",
  "Main Hall",
  "Studio",
  "The Candlewick Theatre",
  "Emma Carter",
];
const languageOf = (text: string) => findLanguage(text, NAMES).language;
const foundIn = (text: string) =>
  Object.keys(findLanguage(text, NAMES).found).sort();

const REPLIES: Record<Language, string[]> = {
  en: [
    "There are three performances on this weekend, and the cards below show the details.",
    "You have no upcoming tickets.",
    "You're welcome!",
    "There's one performance on Friday evening, shown below.",
    "Do children need a ticket?",
    // Words that German spells the same.
    "That ticket was returned, so it will also be shown as returned.",
    "A man in a hat will also need an extra ticket, so the war play was full.",
  ],
  uk: [
    "Цими вихідними в театрі три вистави, їх показано нижче.",
    "На жаль, правила театру не згадують про бар, тому я не можу сказати, чи він є.",
    "Квиток можна повернути не пізніше ніж за 48 годин до початку вистави.\n\nОфіційно підтримувана мова — англійська. Відповіді іншими мовами можуть бути неточними.",
    "Будь ласка!",
    "Дякую!",
  ],
  ru: [
    "В эти выходные в театре три спектакля, карточки ниже.",
    "К сожалению, в правилах театра ничего не сказано о подарочных сертификатах.",
    "Детей младше 5 лет не пускают ни в Main Hall, ни в Studio.",
    "Пожалуйста!",
  ],
  de: [
    "Koffer und anderes Rollgepäck können an der Garderobe nicht abgegeben werden.",
    "Am 8. Januar gibt es zwei Vorstellungen. Sie sind unten zu sehen.",
    "Sie haben ein Ticket, z. B. für The Glass Orchard.",
    "Gern geschehen!",
    "Gern!",
    "Jederzeit!",
    "Kein Problem!",
    "Bitte schön!",
    "Bitte!",
    "Nichts zu danken.",
    // "nie" is Polish too.
    "Tickets werden nie umgetauscht.",
  ],
  pl: [
    "Teatr nie ma własnego parkingu. Najbliższy parking publiczny jest około pięciu minut pieszo stąd.",
    "Zasady teatru nie mówią nic o robieniu zdjęć podczas spektaklu.",
    "Nie ma za co!",
  ],
};

describe("findLanguage", () => {
  it.each(
    LANGUAGES.flatMap((language) =>
      REPLIES[language].map((text) => [language, text] as const),
    ),
  )("%s: %s", (language, text) => {
    expect(languageOf(text)).toBe(language);
    expect(foundIn(text)).toEqual([language]);
  });

  it.each([
    // Real, from a preview (2026-12-16).
    ["Нет, валізу здати до гардероба не можна.", "нет"],
    ["Цими вихідними йдуть три спектаклі, билеты ще є.", "билеты"],
    ["Діти до 5 років не допускаються, это правило театру.", "это"],
    ["Об'єкт закрито, але объект відчинять.", "объект"],
    ["Ще є квитки, а самолёт ні.", "самолёт"],
  ])("a Russian word in a Ukrainian reply: %s", (text, word) => {
    const { language, found } = findLanguage(text, NAMES);
    expect(language).toBeNull();
    expect(found.ru).toEqual([word]);
    expect(found.uk?.length).toBeGreaterThan(0);
  });

  it.each([
    ["В эти выходные идут три спектакля, їх показали.", "їх"],
    ["Эти билеты действительны, що очень хорошо.", "що"],
    ["Эти билеты есть у вас, ґрунт.", "ґрунт"],
    ["Это спектакль для дітей.", "дітей"],
    ["Это очень хороший моє.", "моє"],
  ])("a Ukrainian word in a Russian reply: %s", (text, word) => {
    const { language, found } = findLanguage(text, NAMES);
    expect(language).toBeNull();
    expect(found.uk).toEqual([word]);
    expect(found.ru?.length).toBeGreaterThan(0);
  });

  it("the whole reply in the other of the two is the other language", () => {
    // Real: this was the reply to "Що йде цими вихідними?" (2026-12-17).
    expect(languageOf("Этот уикенд в театре идут три спектакля.")).toBe("ru");
    expect(languageOf("Цього тижня в театрі три вистави.")).toBe("uk");
  });

  it("an English paragraph makes a German reply mixed", () => {
    expect(
      foundIn(
        "Koffer können nicht abgegeben werden.\n\nEnglish is the officially supported language, so please check the source.",
      ),
    ).toEqual(["de", "en"]);
  });

  it.each<[Language, string]>([
    ["uk", "Цього тижня йдуть The Glass Orchard у Main Hall та Salt and Iron."],
    ["ru", "Это The Cartographer\u2019s Daughter, зал Studio."],
    ["de", "Sie sehen The Glass Orchard und Salt and Iron in der Main Hall."],
    ["pl", "Bilet jest na the glass orchard, The Candlewick Theatre."],
    ["en", "The Glass Orchard is in the Main Hall."],
  ])("names do not count in %s: %s", (language, text) => {
    expect(foundIn(text)).toEqual([language]);
  });

  // "ich" is German for "I" and Polish for "their" (the first runs of
  // fix/eval-bot-mistakes).
  it("ich is no evidence: Polish stays Polish and German stays German", () => {
    expect(
      foundIn(
        "Pracownicy nie odpowiadają na zgłoszenia w tym czacie, ale mogę sprawdzić ich status, jeśli o to zapytasz.",
      ),
    ).toEqual(["pl"]);
    expect(
      foundIn("Leider kann ich Ihnen das nicht sagen, aber ich helfe gern."),
    ).toEqual(["de"]);
  });

  it("without the names, a title is English", () => {
    const text = "Bilet jest na The Glass Orchard.";
    expect(Object.keys(findLanguage(text).found).sort()).toEqual(["en", "pl"]);
  });

  it.each(["", "48", "The Glass Orchard, Main Hall", "Прошу!", "Super!"])(
    "cannot decide: %j",
    (text) => {
      expect(findLanguage(text, NAMES)).toEqual({ language: null, found: {} });
    },
  );
});

describe("the frequent words", () => {
  const all = LANGUAGES.flatMap((language) => [...FREQUENT_WORDS[language]]);

  it("are in one list only, once", () => {
    expect(all.filter((word, i) => all.indexOf(word) !== i)).toEqual([]);
  });

  it("have no telling letter of another language", () => {
    for (const language of LANGUAGES) {
      for (const other of LANGUAGES.filter((l) => l !== language)) {
        const wrong = FREQUENT_WORDS[language].filter((word) =>
          [...TELLING_LETTERS[other]].some((letter) => word.includes(letter)),
        );
        expect(wrong, `${language} words with ${other} letters`).toEqual([]);
      }
    }
  });

  it("leave out the words that two languages spell the same", () => {
    const shared =
      "was war will also hat man die den an so in am not to do on a i no we ale nie z та про";
    for (const word of shared.split(" ")) expect(all).not.toContain(word);
  });
});
