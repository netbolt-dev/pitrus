import { describe, expect, it } from "vitest";

import { passwordFault } from "./password-rules.js";

const ADA = { name: "Ada Lovelace", host: "backups.example.test" };

describe("a new password", () => {
  it.each(["", "elevenchars", "correct hor", "\u{1f511}".repeat(11)])(
    "is refused under twelve characters: %j",
    (text) => {
      expect(passwordFault(text, ADA)).toBe("too_short");
    },
  );

  // The most common passwords of twelve characters or more, in the lists of leaked ones.
  it.each([
    "123456789012",
    "1234567890123456",
    "111111111111",
    "password1234",
    "Password2026!",
    "passwordpassword",
    "P@ssw0rd1234",
    "qwertyuiop123",
    "qwertyuiopasdfghjkl",
    "azertyuiop123",
    "1qaz2wsx3edc",
    "1q2w3e4r5t6y",
    "abcdefghijkl",
    "abcd1234abcd1234",
    "zyxwvutsrqpo",
    "administrator",
    "Administrateur",
    "administrator123",
    "motdepasse123",
    "MotDePasse2025",
    "contraseña123",
    "iloveyou1234",
    "jetaime123456",
    "changeme1234",
    "letmein123456",
    "welcome12345",
    "Welcome2Admin!",
    "basketball23",
    "liverpool1234",
    "marseille1313",
    "superman12345",
    "dragon-monkey",
    "x9x9x9x9x9x9",
    "postgres2026",
  ])("is refused among those tried first: %s", (text) => {
    expect(passwordFault(text, ADA)).toBe("common");
  });

  it.each([
    "pitruspitrus",
    "Pitrus-2026!!",
    "adalovelace1",
    "Ada Lovelace 1815",
    "lovelace-admin",
    "backups.example.test",
    "example12345",
  ])("is refused when it is made of what everyone knows: %s", (text) => {
    expect(passwordFault(text, ADA)).toBe("personal");
  });

  it.each([
    "seven lanterns over the quay",
    "correct horse battery",
    "Tr7kq-Zv02m-Lw",
    "zumo de granada fría",
    "un café à la mer",
    "ada et le moulin",
    "password of my grandmother",
    "\u{1f511}\u{1f40b}\u{1f9ca}\u{1f335}\u{1f95d}\u{1f6f6}\u{1f3bb}\u{1f9f5}\u{1fa81}\u{1f344}\u{1f9ed}\u{1f98a}",
  ])("is taken otherwise, whatever its characters: %s", (text) => {
    expect(passwordFault(text, ADA)).toBeUndefined();
  });
});
