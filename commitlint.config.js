// Commit messages: Conventional Commits, a header of 72 characters at most, and no emoji.
// Checked by the commit-msg hook, and in CI for the commits and the title of a pull request.
const EMOJI = /\p{Extended_Pictographic}/u;

/** @type {import("@commitlint/types").UserConfig} */
export default {
  extends: ["@commitlint/config-conventional"],
  plugins: [
    {
      rules: {
        "no-emoji": ({ raw }) => [!EMOJI.test(raw ?? ""), "the message contains an emoji"],
      },
    },
  ],
  rules: {
    "header-max-length": [2, "always", 72],
    "no-emoji": [2, "always"],
  },
};
