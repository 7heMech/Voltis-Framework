import { InvalidEntityTagError } from "#voltis/modules/Http/Headers/Errors/InvalidEntityTagError";

/**
 * Immutable value object for an HTTP entity-tag (RFC 9110 §8.8.3).
 *
 * An entity-tag is an opaque quoted string, optionally flagged "weak" with a
 * `W/` prefix: `"xyzzy"` (strong) or `W/"xyzzy"` (weak). This class holds the
 * opaque value WITHOUT its surrounding quotes plus the weak flag, and owns the
 * two comparison functions the spec defines (§8.8.3.2):
 *
 *  - strong comparison — both tags strong AND opaque values identical.
 *  - weak comparison   — opaque values identical, weak flag ignored.
 *
 * `If-None-Match` uses the weak comparison (RFC 9110 §13.1.2), which is what
 * the conditional-request evaluator relies on.
 *
 * Parsing lives here as static methods rather than in a separate `*Parser`
 * class (unlike `AcceptHeader` / `ContentTypeHeader`): the entity-tag grammar
 * is a flat quoted-token list with no parameters and no escape sequences, so a
 * dedicated parser would be ceremony. The one real hazard — a comma is a legal
 * `etagc` character, so an `If-None-Match` list cannot be split naively on
 * commas — is handled by the quote-aware {@link parseList} scanner.
 */
export class EntityTag
{
    public readonly value: string;
    public readonly isWeak: boolean;

    private constructor(value: string, isWeak: boolean)
    {
        this.value = value;
        this.isWeak = isWeak;
    }

    /**
     * Build an entity-tag from an opaque value. The value must NOT include the
     * surrounding double quotes — they are added by {@link toHeaderValue}. A
     * single pair of surrounding quotes is tolerated and stripped, so a caller
     * who passes an already-quoted value still gets the expected tag.
     *
     * Throws {@link InvalidEntityTagError} if the value contains a character
     * outside the RFC 9110 `etagc` set (a double quote, a control character,
     * or DEL), which would otherwise break the `"..."` wire syntax.
     */
    public static create(value: string, options?: { weak?: boolean }): EntityTag
    {
        const opaque = EntityTag.stripSurroundingQuotes(value);

        EntityTag.assertValidOpaqueValue(opaque);

        return new EntityTag(opaque, options?.weak === true);
    }

    /**
     * Parse a single entity-tag token (`"xyzzy"` or `W/"xyzzy"`). Returns
     * `null` when the token is not a well-formed quoted entity-tag — callers
     * treat a malformed validator as "no match" rather than throwing.
     */
    public static parse(raw: string): EntityTag | null
    {
        const trimmed = raw.trim();

        const isWeak = trimmed.startsWith("W/");
        const body = isWeak ? trimmed.slice(2) : trimmed;

        if (body.length < 2 || body.startsWith("\"") === false || body.endsWith("\"") === false)
        {
            return null;
        }

        const opaque = body.slice(1, -1);

        if (EntityTag.isValidOpaqueValue(opaque) === false)
        {
            return null;
        }

        return new EntityTag(opaque, isWeak);
    }

    /**
     * Parse an `If-None-Match` field value into its entity-tags. The grammar is
     * `1#entity-tag` (RFC 9110 §13.1.2).
     *
     * Scanned quote-aware rather than split on commas: a comma (`0x2C`) is a
     * legal `etagc` character and can appear inside an opaque value, so a naive
     * `split(",")` would corrupt such tags. The `*` form is handled by the
     * caller, not here. Tokens that fail {@link parse} are skipped so one
     * malformed entry does not discard the rest of the list.
     */
    public static parseList(raw: string): EntityTag[]
    {
        const tags: EntityTag[] = [];

        for (const token of EntityTag.splitTopLevelCommas(raw))
        {
            const tag = EntityTag.parse(token);

            if (tag !== null)
            {
                tags.push(tag);
            }
        }

        return tags;
    }

    /**
     * Weak comparison (RFC 9110 §8.8.3.2): opaque values identical, weak flag
     * ignored. This is the comparison `If-None-Match` requires.
     */
    public weakMatches(other: EntityTag): boolean
    {
        return this.value === other.value;
    }

    /**
     * Strong comparison (RFC 9110 §8.8.3.2): both tags strong AND opaque values
     * identical.
     */
    public strongMatches(other: EntityTag): boolean
    {
        return this.isWeak === false && other.isWeak === false && this.value === other.value;
    }

    /**
     * Serialise back to wire form: `"xyzzy"` or `W/"xyzzy"`.
     */
    public toHeaderValue(): string
    {
        const quoted = `"${this.value}"`;

        return this.isWeak ? `W/${quoted}` : quoted;
    }

    /**
     * Split an entity-tag list on the commas that separate tags, leaving commas
     * inside the quoted opaque value untouched. Entity-tags have no internal
     * escape sequence — the first `"` after the opening quote always closes the
     * opaque value — so quote toggling alone is sufficient.
     */
    private static splitTopLevelCommas(source: string): string[]
    {
        const segments: string[] = [];
        let current = "";
        let insideQuotes = false;

        for (let index = 0; index < source.length; index += 1)
        {
            const character = source[index]!;

            if (character === "\"")
            {
                insideQuotes = insideQuotes === false;
                current += character;
                continue;
            }

            if (character === "," && insideQuotes === false)
            {
                segments.push(current);
                current = "";
                continue;
            }

            current += character;
        }

        if (current.trim().length > 0)
        {
            segments.push(current);
        }

        return segments;
    }

    private static stripSurroundingQuotes(value: string): string
    {
        if (value.length >= 2 && value.startsWith("\"") && value.endsWith("\""))
        {
            return value.slice(1, -1);
        }

        return value;
    }

    private static assertValidOpaqueValue(opaque: string): void
    {
        if (EntityTag.isValidOpaqueValue(opaque) === false)
        {
            throw new InvalidEntityTagError(
                opaque,
                "Entity-tag values may not contain double quotes, control characters, or DEL (RFC 9110 §8.8.3 etagc)."
            );
        }
    }

    private static isValidOpaqueValue(opaque: string): boolean
    {
        for (let index = 0; index < opaque.length; index += 1)
        {
            const code = opaque.charCodeAt(index);

            // etagc = %x21 / %x23-7E / obs-text (%x80-FF). Everything else —
            // controls (< 0x21), DQUOTE (0x22), and DEL (0x7F) — is illegal.
            const isLegal = code === 0x21 || (code >= 0x23 && code <= 0x7E) || code >= 0x80;

            if (isLegal === false)
            {
                return false;
            }
        }

        return true;
    }
}
