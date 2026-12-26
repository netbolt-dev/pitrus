// The text of the files a person keeps away from the server, in the language of the interface: the rescue file, and
// the recovery codes alone of an administrator to whom the backups are not open.
import type { KeyPair } from "@pitrus/core";

import type { useTexts } from "../i18n/index.js";
import { shortFingerprint } from "../keys/fingerprint.js";
import { rescueFile, rescueFileName } from "../keys/master-key-file.js";

type Translate = ReturnType<typeof useTexts>["t"];

export interface KeptFile {
  readonly name: string;
  readonly text: string;
}

export async function rescueFileOf(t: Translate, pair: KeyPair, codes: readonly string[]): Promise<KeptFile> {
  return {
    name: rescueFileName(location.hostname, await shortFingerprint(pair.publicKey)),
    text: rescueFile(pair, codes, new Date(), {
      intro: t("rescueFile.fileIntro", { address: location.origin }),
      codes: t("rescueFile.fileCodes"),
      masterKey: t("rescueFile.fileMasterKey"),
    }),
  };
}

export function codesFileOf(t: Translate, account: string, codes: readonly string[]): KeptFile {
  const intro = t("visit.codes.fileIntro", { name: account, address: location.origin });
  return {
    name: "pitrus-recovery-codes.txt",
    text: `${[intro, t("visit.codes.fileUse"), "", ...codes].join("\n")}\n`,
  };
}
