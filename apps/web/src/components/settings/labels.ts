// The label of each field of the settings, by its name in the request: a refused request names the field.
import type { MessageKey } from "../../i18n/messages.js";

/** Gives the text of a key: `t` of useTexts. */
type Said = (key: MessageKey) => string;

export function storageLabels(t: Said): Record<string, string> {
  return {
    endpoint: t("settings.endpoint"),
    region: t("settings.region"),
    bucket: t("settings.bucket"),
    prefix: t("settings.prefix"),
    accessKeyId: t("settings.accessKeyId"),
    secretAccessKey: t("settings.secretAccessKey"),
    keepDays: t("settings.keepDays"),
  };
}
