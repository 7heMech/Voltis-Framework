import type { InputTransform } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";
import { StringLeafWalker } from "@voltis/modules/Utilities/StringLeafWalker/StringLeafWalker";

// Built-in input transform: converts every empty-string value in the parsed request
// input to `null` — a deliberate, opt-out-able smart normalisation (see the
// character-encoding rule). Only the exact empty string `""` is converted; whitespace is
// left intact, so declare this after `TrimStrings` if `"   "` should also become `null`.
export class ConvertEmptyStringsToNull implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return StringLeafWalker.walk(input, (leaf) => (leaf === "" ? null : leaf));
    }
}
