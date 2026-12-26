// What a password must be (docs/adr/0057): long enough, and not one of those tried first. No rule of composition: a
// capital and a digit make a password harder to remember, hardly harder to guess. The browser alone can say so, since
// the server never sees a password.
//
// A list of whole passwords would hold few of twelve characters or more, and miss the next one: the most common ones
// are made of a few pieces instead, put one after the other. A password made of such pieces only is refused: the words
// of WORDS, the runs of the alphabet and of the keyboards, a character repeated, a year or a few digits, and the letters
// written as digits or signs.

import { isLongEnough } from "./sealing.js";

/** Why a password is refused: too short, among those tried first, or made of what everyone knows of the account. */
export type PasswordFault = "too_short" | "common" | "personal";

/** The words of the most common passwords, in lower case and without accents, in the languages of the interface. */
const WORDS = new Set(
  `password passwort passw0rd pass motdepasse mdp contrasena contrasenia clave secret secreto secrete login admin
  administrator administrateur administrador root user utilisateur usuario guest invite test testing demo default
  changeme changezmoi welcome bienvenue bienvenido hello bonjour hola letmein access system server serveur servidor
  master maitre super backup backups sauvegarde postgres postgresql postgre database databases docker dokploy linux
  ubuntu windows google facebook apple samsung internet computer ordinateur azerty qwerty qwertz iloveyou jetaime
  teamo tequiero love loveyou loveme lover amour amor mon ton son my your the and one two three you me monkey dragon
  football soccer baseball basketball hockey tennis princess princesse princesa sunshine soleil shadow flower fleur
  killer pokemon starwars superman batman spiderman naruto minecraft fortnite playstation nintendo jesus christ angel
  ange michael michelle jordan jennifer jessica ashley daniel charlie thomas nicolas alexandre julien camille marseille
  paris london barcelona madrid real liverpool chelsea arsenal juventus ronaldo messi france espana england america
  mustang ferrari porsche mercedes yamaha harley freedom forever whatever trustno trust nothing summer winter spring
  autumn ete hiver printemps automne verano invierno january february march april june july august september october
  november december janvier fevrier avril juin juillet aout septembre octobre novembre decembre monday friday lundi
  vendredi family famille familia maman papa mama mother father chocolate chocolat cookie cheese pizza banana orange
  silver golden diamond matrix ninja hunter ranger buster tigger ginger pepper maggie bailey harry potter hogwarts
  secure security securite seguridad private temp temporary new nouveau nuevo old key cle numero number company
  entreprise empresa office bureau prod production staging dev local localhost oracle mysql redis mongo node`.split(
    /\s+/u,
  ),
);

/** The runs people type: each one also counts backwards. */
const RUNS = [
  "abcdefghijklmnopqrstuvwxyz",
  "01234567890",
  "qwertyuiop",
  "asdfghjkl",
  "zxcvbnm",
  "azertyuiop",
  "qsdfghjklm",
  "wxcvbn",
  "qwertzuiop",
  "yxcvbnm",
  "1qaz2wsx3edc4rfv5tgb6yhn7ujm",
  "1q2w3e4r5t6y7u8i9o0p",
  "q1w2e3r4t5y6u7i8o9p0",
  "a1z2e3r4t5y6u7i8o9p0",
].flatMap((run) => [run, Array.from(run).reverse().join("")]);

/** The digits and signs people write for a letter; `1` and `!` stand for an i or for an l. */
const LETTERS: Readonly<Record<string, string>> = {
  "0": "o",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "8": "b",
  "9": "g",
  "@": "a",
  $: "s",
  "+": "t",
};

/** Lower case, without accents: how the pieces are compared. */
function plain(text: string): string {
  return text.normalize("NFKC").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

function unmasked(text: string, one: string): string {
  return Array.from(text)
    .map((character) => (character === "1" || character === "!" ? one : (LETTERS[character] ?? character)))
    .join("");
}

/** The longest run of the alphabet, of the digits or of a keyboard that starts here, of three characters at least. */
function runLength(text: string, start: number): number {
  let longest = 0;
  for (let length = 3; start + length <= text.length; length++) {
    const piece = text.slice(start, start + length);
    if (!RUNS.some((run) => run.includes(piece))) break;
    longest = length;
  }
  return longest;
}

/** Whether a text is made of common pieces and of these words only, one after the other. */
function madeOf(text: string, words: ReadonlySet<string>): boolean {
  const readings = [text, unmasked(text, "i"), unmasked(text, "l")];
  const longestWord = Math.max(...[...words].map((word) => word.length));
  // reached[i]: the first i characters are made of such pieces.
  const reached = [true, ...Array.from({ length: text.length }, () => false)];
  for (let start = 0; start < text.length; start++) {
    if (reached[start] !== true) continue;
    const rest = text.slice(start);
    const ends = [
      // The same character again and again, a year or a few digits, one or two signs.
      /^(.)\1{2,}/u.exec(rest)?.[0].length ?? 0,
      /^[ -/:-@[-`{-~]{1,2}/u.exec(rest)?.[0].length ?? 0,
    ];
    const digits = /^\d{1,4}/u.exec(rest)?.[0].length ?? 0;
    for (let length = 1; length <= digits; length++) ends.push(length);
    const run = runLength(text, start);
    for (let length = 3; length <= run; length++) ends.push(length);
    for (let length = 2; length <= longestWord && start + length <= text.length; length++) {
      if (readings.some((reading) => words.has(reading.slice(start, start + length)))) ends.push(length);
    }
    for (const length of ends) if (length > 0) reached[start + length] = true;
  }
  return reached[text.length] === true;
}

/** Whether a text repeats a few characters: `abcabcabcabc`, `x9x9x9x9x9x9`. */
function repeats(text: string): boolean {
  return /^(.{1,4})\1+.{0,3}$/u.test(text);
}

/** The words everyone knows of this account: its name, Pitrus, and the address of the page. */
function personalWords(account: { readonly name: string; readonly host: string }): string[] {
  const parts = [account.name, account.host].flatMap((text) => plain(text).split(/[^\p{L}\p{N}]+/u));
  return [...parts, plain(account.name).replace(/[^\p{L}\p{N}]+/gu, ""), "pitrus"].filter((word) => word.length >= 2);
}

/** What refuses this password for this account; undefined for one Pitrus takes. */
export function passwordFault(
  password: string,
  account: { readonly name: string; readonly host: string },
): PasswordFault | undefined {
  if (!isLongEnough(password)) return "too_short";
  const text = plain(password);
  if (repeats(text) || madeOf(text, WORDS)) return "common";
  return madeOf(text, new Set([...WORDS, ...personalWords(account)])) ? "personal" : undefined;
}
