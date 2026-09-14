import { PageInvariantError } from "@voltis/modules/Pagination/Errors/PageInvariantError";
import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";

/**
 * The runtime twins of the page classes' field types. A page can be
 * built by userland from values the type system never saw — a JSON
 * body, a hand-rolled paginator — so each constructor judges its
 * fields to their honest domain and refuses with `PageInvariantError`
 * naming the field. One owner for the checks the classes share; the
 * predicate and the describer are public so an option judged elsewhere
 * — with a different error — refuses in the same words.
 */
export class PageFieldGuards
{
    public static requireItems(items: unknown): void
    {
        if (Array.isArray(items) === false)
        {
            throw new PageInvariantError(`items takes an array — received ${PageFieldGuards.describe(items)}`);
        }
    }

    /**
     * A page number or size is a count: `Number.isSafeInteger` is the
     * floor (past 2^53 an integer has already lost precision), and zero
     * or a negative count is no page at all.
     */
    public static requirePositiveSafeInteger(value: unknown, fieldName: string): void
    {
        if (PageFieldGuards.isPositiveSafeInteger(value) === false)
        {
            throw new PageInvariantError(`${fieldName} takes a positive safe integer — received ${PageFieldGuards.describe(value)}`);
        }
    }

    public static isPositiveSafeInteger(value: unknown): value is number
    {
        return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
    }

    /** `null` is a stated absence — no count was asked for — never a stand-in for zero. */
    public static requireNonNegativeSafeIntegerOrNull(value: unknown, fieldName: string): void
    {
        if (value === null)
        {
            return;
        }

        if (typeof value !== "number" || Number.isSafeInteger(value) === false || value < 0)
        {
            throw new PageInvariantError(
                `${fieldName} takes null or a non-negative safe integer — received ${PageFieldGuards.describe(value)}`
            );
        }
    }

    /** A cursor is carried, never judged here: any string is a candidate, and `null` is the end of the walk. */
    public static requireCursorOrNull(value: unknown, fieldName: string): void
    {
        if (value !== null && typeof value !== "string")
        {
            throw new PageInvariantError(`${fieldName} takes a cursor or null — received ${PageFieldGuards.describe(value)}`);
        }
    }

    public static requireBoolean(value: unknown, fieldName: string): void
    {
        if (typeof value !== "boolean")
        {
            throw new PageInvariantError(`${fieldName} takes a boolean — received ${PageFieldGuards.describe(value)}`);
        }
    }

    /** The over-fetch that answers `hasNext` is trimmed before a page is built; a page never holds more rows than its size. */
    public static requireCapacity(itemCount: number, size: number): void
    {
        if (itemCount > size)
        {
            throw new PageInvariantError(`a page of size ${size} cannot hold ${itemCount} items`);
        }
    }

    public static requireLinks(links: unknown): void
    {
        if (typeof links !== "object" || links === null || Array.isArray(links))
        {
            throw new PageInvariantError(`links takes an object with next and previous — received ${PageFieldGuards.describe(links)}`);
        }
    }

    /**
     * A keyset link exists exactly when the cursor it continues from
     * does: a URL beside a cursor, `null` beside `null`. Anything else
     * would send a client past the end of the walk, or strand it short.
     */
    public static requireLinkForCursor(link: unknown, cursor: Cursor | null, linkName: string, cursorName: string): void
    {
        if (link !== null && (typeof link !== "string" || link.length === 0))
        {
            throw new PageInvariantError(`${linkName} takes a URL or null — received ${PageFieldGuards.describe(link)}`);
        }

        if ((link !== null) !== (cursor !== null))
        {
            throw new PageInvariantError(
                `${linkName} takes a URL exactly when ${cursorName} is present — received ${PageFieldGuards.describe(link)} ` +
                `while ${cursorName} is ${cursor === null ? "null" : "present"}`
            );
        }
    }

    /** A value as an error message names it: strings quoted, everything else by kind or by value. */
    public static describe(value: unknown): string
    {
        if (typeof value === "string")
        {
            return `'${value}'`;
        }

        if (value === null)
        {
            return "null";
        }

        if (typeof value === "function")
        {
            return "a function";
        }

        if (typeof value === "object")
        {
            return Array.isArray(value) ? "an array" : "an object";
        }

        return String(value);
    }
}
