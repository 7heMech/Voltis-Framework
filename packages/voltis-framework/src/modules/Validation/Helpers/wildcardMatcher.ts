/**
 * Lookup a `<fieldPath>.<ruleName>` style key in a custom-messages map,
 * with wildcard `*` support for array-index segments.
 *
 * `tags.0.name.required` matches a key `tags.*.name.required`. The exact
 * path is checked first; if no exact match, the helper walks the keys
 * and tries each as a wildcard pattern.
 *
 * Returns the matched message or `undefined` when nothing matches.
 */
export function findCustomMessage(
    actualKey: string,
    customMessages: Readonly<Record<string, string>>
): string | undefined
{
    if (actualKey in customMessages)
    {
        return customMessages[actualKey];
    }

    for (const candidateKey of Object.keys(customMessages))
    {
        if (!candidateKey.includes("*"))
        {
            continue;
        }

        if (matchesWildcardPattern(actualKey, candidateKey))
        {
            return customMessages[candidateKey];
        }
    }

    return undefined;
}

/**
 * Check whether a concrete dot-notation path matches a wildcard pattern.
 * `tags.0.name` matches `tags.*.name`. Wildcards only span a single
 * segment — `tags.*` does NOT match `tags.0.name`.
 */
export function matchesWildcardPattern(actualPath: string, pattern: string): boolean
{
    const actualSegments = actualPath.split(".");
    const patternSegments = pattern.split(".");

    if (actualSegments.length !== patternSegments.length)
    {
        return false;
    }

    for (let index = 0; index < patternSegments.length; index++)
    {
        const patternSegment = patternSegments[index]!;
        const actualSegment = actualSegments[index]!;

        if (patternSegment === "*")
        {
            continue;
        }

        if (patternSegment !== actualSegment)
        {
            return false;
        }
    }

    return true;
}
