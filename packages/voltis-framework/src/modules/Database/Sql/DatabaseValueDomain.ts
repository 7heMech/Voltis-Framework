import { Instant } from "#voltis/modules/DateTime/Instant";
import { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "#voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "#voltis/modules/DateTime/LocalTime";
import { UnstorableText } from "#voltis/modules/Database/Sql/Types/UnstorableText";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";

/**
 * The runtime twin of `DatabaseValue` — the ONE judge of what a bind
 * may carry, consulted at every bind boundary: the builder's operand
 * funnel, and the raw compilers' positional, named and template
 * parameters. The type is a lens the declaration guarantees for
 * TypeScript callers; a JavaScript caller, or a cast, can hand a bind
 * any object — an ordering, a builder, an un-awaited promise — and
 * the driver would serialise it as a JSON document, so a text column
 * would store it and a comparison would match nothing, silently. The
 * domain is therefore validated where the value is bound: a primitive,
 * `null`, a datetime primitive, a `Date`, bytes, an array of these
 * (elements checked), or a plain object — a JSON document, whose
 * interior is the caller's own but for its text (a primitive inside it
 * serialises through its `toJSON()`, the honest form). `undefined` is
 * refused as every path refuses it: `null` is SQL NULL. Each boundary
 * throws its own error class with the sentence composed here, so the
 * wording is one wording wherever a value is refused.
 *
 * A string must be text the database can store as written, wherever it
 * sits: bound alone, as an array's element, or as a key or a string at
 * any depth of a JSON document. Two kinds of character are refused
 * (`UnstorableText`):
 *
 * - **A lone surrogate**, half of a pair, left by text cut mid-character
 *   or sent as a JSON escape. It has no UTF-8 form, so the driver cannot
 *   send it as written: unrefused, it would reach the server silently as
 *   U+FFFD, a different string from the one the caller bound. Inside a
 *   document, `JSON.stringify` writes it as an unpaired `\ud800` escape
 *   instead, which `jsonb` refuses at the server.
 * - **A NUL character** (U+0000). PostgreSQL stores none in text, and
 *   refuses one at the server: in a text bind as an invalid byte
 *   sequence (22021), and in a document as an unsupported escape
 *   (22P05). A NUL is ordinary in bytes, which are bound as a
 *   `Uint8Array`.
 *
 * Either refusal at the server would, inside a transaction, abort it,
 * so both are refused here, before any session sees the statement, and
 * never repaired: a repaired value is not the one that was validated.
 * The grammar re-checks every bind it emits (`StatementEmission.bind`),
 * which covers the expressions that build their binds without
 * consulting this judge.
 */
export class DatabaseValueDomain
{
    public static isValue(value: unknown): value is DatabaseValue
    {
        switch (typeof value)
        {
            case "string":
                return DatabaseValueDomain.unstorableTextIn(value) === null;
            case "number":
            case "bigint":
            case "boolean":
                return true;
            case "object":
                break;
            default:
                return false;
        }

        if (value === null || value instanceof Uint8Array || value instanceof Date)
        {
            return true;
        }

        if (value instanceof Instant || value instanceof LocalDate || value instanceof LocalDateTime || value instanceof LocalTime)
        {
            return true;
        }

        if (Array.isArray(value))
        {
            return DatabaseValueDomain.isValueList(value);
        }

        return DatabaseValueDomain.isPlainObject(value) && DatabaseValueDomain.holdsUnstorableText(value) === false;
    }

    /**
     * Whether a bind is, or holds, a string the database cannot store as
     * written — one with a lone surrogate or a NUL character — at any
     * depth of an array or of a JSON document, a document's keys
     * included. A document, and an object inside it, is walked by its own
     * enumerable fields, each key checked whatever its value — one
     * `JSON.stringify` would drop, such as `undefined`, included — while
     * an object with a `toJSON()` — a datetime primitive, a `Date` —
     * serialises as it writes itself and is not walked, and bytes hold
     * no text.
     */
    public static holdsUnstorableText(value: unknown): boolean
    {
        return DatabaseValueDomain.unstorableTextWithin(value, new Set()) !== null;
    }

    /** Every element a value — an `in()` list, a positional parameter array. */
    public static isValueList(values: readonly unknown[]): values is readonly DatabaseValue[]
    {
        return values.every((element) => DatabaseValueDomain.isValue(element));
    }

    /** The refusal as one sentence: what was received, and what to do instead. */
    public static refusal(value: unknown): string
    {
        return `${DatabaseValueDomain.describe(value)} is not a database value — ${DatabaseValueDomain.remedy(value)}`;
    }

    /** What was received, without its content: `undefined`, `a Promise`, `a function`, `an instance of a class`, … */
    public static describe(value: unknown): string
    {
        if (value === undefined)
        {
            return "undefined";
        }

        if (value instanceof Promise)
        {
            return "a Promise";
        }

        const unstorableText = DatabaseValueDomain.unstorableTextOf(value);

        if (unstorableText !== null)
        {
            const character = DatabaseValueDomain.characterNameOf(unstorableText);

            if (typeof value === "string")
            {
                return `a string holding ${character}`;
            }

            return Array.isArray(value) ? `an array holding a string with ${character}` : `a JSON document holding a string with ${character}`;
        }

        if (Array.isArray(value))
        {
            return "an array holding a non-value element";
        }

        return typeof value === "object" ? "an instance of a class" : `a ${typeof value}`;
    }

    /** What to do instead, for the value received. */
    public static remedy(value: unknown): string
    {
        if (value === undefined)
        {
            return "use null for SQL NULL";
        }

        if (value instanceof Promise)
        {
            return "await it before binding";
        }

        const unstorableText = DatabaseValueDomain.unstorableTextOf(value);

        if (unstorableText === UnstorableText.LoneSurrogate)
        {
            return "a lone surrogate, half of a UTF-16 pair, has no UTF-8 form, so the text cannot be sent as written; check it " +
                "with isWellFormed() before binding, or replace such characters deliberately with toWellFormed()";
        }

        if (unstorableText === UnstorableText.NulCharacter)
        {
            return "PostgreSQL stores no NUL character (U+0000) in text or in a JSON document; remove it before binding, or bind " +
                "the value as bytes (a Uint8Array) for a bytea column";
        }

        return "a bind takes a primitive, null, a datetime primitive, a Date, bytes, an array of these, or a plain object for a JSON " +
            "column; an ordering, a builder or another class instance would reach the driver serialised as a JSON document";
    }

    /** What makes one string unstorable, the lone surrogate checked first, or `null` when it can be stored as written. */
    private static unstorableTextIn(text: string): UnstorableText | null
    {
        if (text.isWellFormed() === false)
        {
            return UnstorableText.LoneSurrogate;
        }

        return text.includes("\u0000") ? UnstorableText.NulCharacter : null;
    }

    /** The first unstorable text found in `value`, walked as `holdsUnstorableText()` describes, or `null` when it holds none. */
    private static unstorableTextWithin(value: unknown, walkedObjects: Set<object>): UnstorableText | null
    {
        if (typeof value === "string")
        {
            return DatabaseValueDomain.unstorableTextIn(value);
        }

        // An object met again, shared or in a cycle, was walked the first time.
        if (typeof value !== "object" || value === null || walkedObjects.has(value))
        {
            return null;
        }

        walkedObjects.add(value);

        if (Array.isArray(value))
        {
            for (const element of value)
            {
                const found = DatabaseValueDomain.unstorableTextWithin(element, walkedObjects);

                if (found !== null)
                {
                    return found;
                }
            }

            return null;
        }

        if (ArrayBuffer.isView(value) || typeof Reflect.get(value, "toJSON") === "function")
        {
            return null;
        }

        for (const [documentKey, documentValue] of Object.entries(value))
        {
            const found = DatabaseValueDomain.unstorableTextIn(documentKey) ?? DatabaseValueDomain.unstorableTextWithin(documentValue, walkedObjects);

            if (found !== null)
            {
                return found;
            }
        }

        return null;
    }

    /**
     * What makes a value refused for its text alone: a string, an array
     * or a JSON document holding unstorable text. A class instance
     * holding some is refused as a class instance, and named as one, so
     * it gives `null`.
     */
    private static unstorableTextOf(value: unknown): UnstorableText | null
    {
        if (typeof value === "string" || Array.isArray(value))
        {
            return DatabaseValueDomain.unstorableTextWithin(value, new Set());
        }

        if (typeof value === "object" && value !== null && DatabaseValueDomain.isPlainObject(value))
        {
            return DatabaseValueDomain.unstorableTextWithin(value, new Set());
        }

        return null;
    }

    /** The character a refusal names: `a lone surrogate`, or `a NUL character`. */
    private static characterNameOf(unstorableText: UnstorableText): string
    {
        return unstorableText === UnstorableText.LoneSurrogate ? "a lone surrogate" : "a NUL character";
    }

    /** A JSON document's shape: an object whose prototype is `Object.prototype`, or none. */
    private static isPlainObject(value: object): boolean
    {
        const prototype: unknown = Object.getPrototypeOf(value);

        return prototype === Object.prototype || prototype === null;
    }
}
