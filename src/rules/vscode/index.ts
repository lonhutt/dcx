import type { Rule } from "../rule";
import {
  duplicateExtension,
  extensionDeprecated,
  extensionNotAllowed,
  extensionNotFound,
  extensionNotPortable,
  extensionVersionNotAllowed,
  ineffectiveApplicationSetting,
  invalidExtensionId,
} from "./rules";

export const vscodeRules: Rule[] = [
  invalidExtensionId,
  duplicateExtension,
  extensionNotAllowed,
  extensionVersionNotAllowed,
  extensionNotFound,
  extensionNotPortable,
  extensionDeprecated,
  ineffectiveApplicationSetting,
];
