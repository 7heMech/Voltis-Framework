/**
 * A nested-object representation of validation errors.
 *
 * Leaves are arrays of error messages. Nested keys come from dot-notation
 * paths (e.g. `address.postcode` becomes `{ address: { postcode: [...] } }`).
 *
 * This is what `ErrorBag.nested()` returns and what frontend frameworks
 * actually need for inline form-field error rendering.
 */
export type NestedErrors = {
    [key: string]: string[] | NestedErrors;
};

/**
 * Structured collection of validation errors keyed by dot-notation field path.
 *
 * Designed to expose three views:
 *  - `first()` — one message per field, ideal for compact form UX.
 *  - `all()` — every message per field, ideal for bulk error displays.
 *  - `nested()` — fully nested object shape, ideal for nested-form rendering.
 *
 * Internal storage is a flat `Map<dotPath, string[]>`; the nested view
 * is built on demand. Wildcard matching for indexed array paths
 * (e.g. `tags.*.name`) is handled at the message-lookup layer rather
 * than inside the bag itself, so the storage stays simple.
 */
export class ErrorBag
{
    private readonly errors: Map<string, string[]>;

    public constructor()
    {
        this.errors = new Map();
    }

    public add(field: string, message: string): void
    {
        const existing = this.errors.get(field);

        if (existing === undefined)
        {
            this.errors.set(field, [message]);
            return;
        }

        existing.push(message);
    }

    public has(field: string): boolean
    {
        return this.errors.has(field);
    }

    public isEmpty(): boolean
    {
        return this.errors.size === 0;
    }

    public count(): number
    {
        let total = 0;

        for (const messages of this.errors.values())
        {
            total += messages.length;
        }

        return total;
    }

    /**
     * Returns the first error message per field, as a flat object.
     */
    public first(): Record<string, string>
    {
        const output: Record<string, string> = {};

        for (const [field, messages] of this.errors.entries())
        {
            if (messages.length > 0)
            {
                output[field] = messages[0]!;
            }
        }

        return output;
    }

    /**
     * Returns all error messages per field, keyed by dot-notation path.
     * This shape matches `ValidationException.errors`, so it's what we hand
     * to the HTTP exception.
     */
    public all(): Record<string, string[]>
    {
        const output: Record<string, string[]> = {};

        for (const [field, messages] of this.errors.entries())
        {
            output[field] = [...messages];
        }

        return output;
    }

    /**
     * Returns a fully nested object shape derived from dot-notation field
     * paths. `address.postcode` becomes `{ address: { postcode: [...] } }`.
     */
    public nested(): NestedErrors
    {
        const output: NestedErrors = {};

        for (const [field, messages] of this.errors.entries())
        {
            this.placeNested(output, field.split("."), [...messages]);
        }

        return output;
    }

    public merge(other: ErrorBag): void
    {
        for (const [field, messages] of other.errors.entries())
        {
            for (const message of messages)
            {
                this.add(field, message);
            }
        }
    }

    private placeNested(target: NestedErrors, segments: string[], messages: string[]): void
    {
        const lastIndex = segments.length - 1;
        let cursor: NestedErrors = target;

        for (let index = 0; index < lastIndex; index++)
        {
            const segment = segments[index]!;
            const next = cursor[segment];

            if (next === undefined || Array.isArray(next))
            {
                const replacement: NestedErrors = {};
                cursor[segment] = replacement;
                cursor = replacement;
            }
            else
            {
                cursor = next;
            }
        }

        cursor[segments[lastIndex]!] = messages;
    }
}
