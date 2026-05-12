/**
 * Substitute `:placeholder` tokens in a message template with values from
 * the supplied map. Unknown placeholders are left untouched (so a typo in
 * a custom message produces a visibly broken message rather than a
 * silently empty one).
 *
 * Example:
 *   formatMessage("Must be at least :min characters.", { min: 5 })
 *   → "Must be at least 5 characters."
 */
export function formatMessage(template: string, placeholders: Record<string, unknown>): string
{
    return template.replace(/:([a-zA-Z][a-zA-Z0-9_]*)/g, (match, key) =>
    {
        if (key in placeholders)
        {
            return stringify(placeholders[key]);
        }

        return match;
    });
}

/**
 * Default attribute-name humaniser used when no explicit attribute name
 * is registered for a field. Converts `accountType.companyName` →
 * `account type company name`. Keeps the spacing simple — userland
 * overrides via `RequestValidation.attributes()` for anything fancier.
 */
export function humaniseAttribute(fieldPath: string): string
{
    return fieldPath
        .replace(/\./g, " ")
        .replace(/([a-z])([A-Z])/g, "$1 $2")
        .replace(/_/g, " ")
        .toLowerCase();
}

function stringify(value: unknown): string
{
    if (value === null || value === undefined)
    {
        return "";
    }

    if (Array.isArray(value))
    {
        return value.map(stringify).join(", ");
    }

    if (value instanceof Date)
    {
        return value.toISOString();
    }

    return String(value);
}
