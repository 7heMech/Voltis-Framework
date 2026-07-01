import type { InputTransform } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";
import { StringLeafWalker } from "@voltis/modules/Utilities/StringLeafWalker/StringLeafWalker";

// Built-in input transform: trims leading and trailing whitespace from every string
// value in the parsed request input. Declared before `ConvertEmptyStringsToNull` in the
// default kernel list so a whitespace-only field (`"   "`) collapses to `""` and is then
// converted to `null`.
export class TrimStrings implements InputTransform
{
    public apply(input: unknown): unknown
    {
        return StringLeafWalker.walk(input, (leaf) => leaf.trim());
    }
}
