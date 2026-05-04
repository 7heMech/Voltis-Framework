/**
 * Escapes arbitrary text so it can be embedded literally in a `RegExp` source string.
 */
export function escapeRegularExpression(value: string): string
{
    return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
