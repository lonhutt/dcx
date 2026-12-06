import type { Rule } from "../rule";
import { imageNoDigest, mutableBuildArg, unpinnedExtension, unpinnedImage } from "./rules";

export const reproRules: Rule[] = [
  unpinnedImage,
  imageNoDigest,
  unpinnedExtension,
  mutableBuildArg,
];
