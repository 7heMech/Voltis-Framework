/**
 * Reads one field out of the input a form was last submitted with, as
 * the text to put back in the form.
 */
export class OldInputReader
{
    public static readonly displayName: string = "OldInputReader";

    // A whole number written the one way an array index is written, so
    // "01" and "length" are never read as a place in an array.
    private static readonly ARRAY_INDEX: RegExp = /^(?:0|[1-9][0-9]*)$/;

    /**
     * The value at `field`, a path of names joined by dots (`email`,
     * `address.city`, `tags.0`), as text. A string is returned as it is,
     * and a number or a boolean as its text. Anything else gives an empty
     * string: a field that was not submitted, a path that leads nowhere,
     * and a value that is a list or a group of fields.
     */
    public static textAt(oldInput: Readonly<Record<string, unknown>>, field: string): string
    {
        if (typeof field !== "string" || field === "")
        {
            return "";
        }

        let current: unknown = oldInput;

        for (const segment of field.split("."))
        {
            const next = OldInputReader.step(current, segment);

            if (next.outcome === "missing")
            {
                return "";
            }

            current = next.value;
        }

        if (typeof current === "string")
        {
            return current;
        }

        if (typeof current === "boolean" || (typeof current === "number" && Number.isFinite(current)))
        {
            return String(current);
        }

        return "";
    }

    /**
     * One step of the path: the entry `segment` names in `container`.
     * Only an entry the container itself holds is read, never one it
     * inherits, so a segment such as `constructor` or `__proto__` leads
     * nowhere.
     */
    private static step(
        container: unknown,
        segment: string
    ): { readonly outcome: "found"; readonly value: unknown } | { readonly outcome: "missing" }
    {
        if (Array.isArray(container))
        {
            return OldInputReader.ARRAY_INDEX.test(segment) && Object.hasOwn(container, segment)
                ? { outcome: "found", value: (container as readonly unknown[])[Number(segment)] }
                : { outcome: "missing" };
        }

        if (OldInputReader.isPlainObject(container) && Object.hasOwn(container, segment))
        {
            return { outcome: "found", value: container[segment] };
        }

        return { outcome: "missing" };
    }

    private static isPlainObject(candidate: unknown): candidate is Readonly<Record<string, unknown>>
    {
        if (typeof candidate !== "object" || candidate === null)
        {
            return false;
        }

        const prototype: unknown = Object.getPrototypeOf(candidate);

        return prototype === Object.prototype || prototype === null;
    }
}
