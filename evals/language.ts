// The five languages of the evals and a small language check of our own
// (US-19b2; Decision log "US-19 scope" (5), "US-19b2 scope" (2)).

export const LANGUAGES = ["en", "uk", "ru", "de", "pl"] as const;
export type Language = (typeof LANGUAGES)[number];

export const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  uk: "Ukrainian",
  ru: "Russian",
  de: "German",
  pl: "Polish",
};

export interface FoundLanguage {
  // Null: evidence for no language, or for several.
  language: Language | null;
  // The words that are evidence, by language.
  found: Partial<Record<Language, string[]>>;
}

// Letters that only this one of the five has.
export const TELLING_LETTERS: Record<Language, string> = {
  en: "",
  uk: "іїєґ",
  ru: "ыэъё",
  de: "äöüß",
  pl: "ąćęłńśźż",
};

const words = (text: string): readonly string[] => text.trim().split(/\s+/);

// Frequent words of one language only. A word that two of the five spell the
// same is in no list, so it is evidence for neither: was, war, will, also,
// hat, man, die, den, an, so, in, am, not, to, do, on, a, i, no, we, ale, nie, z,
// ich, "та" and "про".
export const FREQUENT_WORDS: Record<Language, readonly string[]> = {
  en: words(`the and is are be you your of for with this that these there can
    have has please from our they their at what where when how which does if
    during allowed any it's i'm welcome here need there's here's that's
    what's you're you'll you've they're we're we'll don't doesn't can't isn't
    aren't`),
  uk: words(`що це цей цього цими або якщо також можна ви але чи щоб буде може
    можуть років після нижче дякую ласка квиток квитки вистава вистави вистав
    йде йдуть вже ще немає`),
  ru: words(`и с но или что если нет есть только можно нельзя также он она как
    когда где после будет может могут лет к их ниже билет спасибо пожалуйста
    здравствуйте извините сожалению`),
  de: words(`der das dem und ist sind nicht nichts sie ihr ihre ihren ihnen ein
    eine einen einer kein keine keinen mit auf zu zum zur von vom bei nach wir
    uns es wird werden kann haben wenn oder gern gerne geschehen bitte
    danke danken jederzeit immer viel bis sowie`),
  pl: words(`ma jest dla oraz czy od przed przy jak lub które który można może
    mogę mamy jeśli przez w tylko tak bilet bilety`),
};

const normalise = (text: string) =>
  text.toLowerCase().replace(/[\u2018\u2019\u02bc]/g, "'");

// Decides only when every telling word speaks for the same language: a reply
// is written in one language, so a single foreign word makes it mixed.
export function findLanguage(
  text: string,
  properNames: readonly string[] = [],
): FoundLanguage {
  const names = properNames.map(normalise).sort((a, b) => b.length - a.length);
  const rest = names.reduce(
    (left, name) => left.replaceAll(name, " "),
    normalise(text),
  );
  const found: FoundLanguage["found"] = {};
  for (const word of new Set(rest.match(/\p{L}+(?:'\p{L}+)*/gu) ?? [])) {
    for (const language of LANGUAGES) {
      const tells =
        FREQUENT_WORDS[language].includes(word) ||
        [...TELLING_LETTERS[language]].some((letter) => word.includes(letter));
      if (tells) (found[language] ??= []).push(word);
    }
  }
  const languages = LANGUAGES.filter((language) => found[language]);
  return { language: languages.length === 1 ? languages[0] : null, found };
}

// How each language names English: the disclaimer cannot do without it.
const ENGLISH: Record<Language, string> = {
  en: "english",
  uk: "англійськ",
  ru: "английск",
  de: "englisch",
  pl: "angielsk",
};

// The languages in which the text names English.
export const englishMentions = (text: string): Language[] =>
  LANGUAGES.filter((language) => normalise(text).includes(ENGLISH[language]));
