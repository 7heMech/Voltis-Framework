import { PrototypeSafeJson } from "@voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";

/**
 * The pinned Postgres → TypeScript scalar map, keyed by the
 * catalogue OIDs PostgreSQL has frozen forever. Pinning our own
 * parsers for the precision-critical scalars means a pg upgrade can
 * never silently change what a column comes back as — the exact
 * class of drift that turns an `int8` into a lossy `number` one
 * minor version later.
 *
 * What is pinned here (text format):
 *   - `int2` / `int4` → `number` (always exact)
 *   - `int8` → `string` (beyond 2^53 a `number` loses integer
 *     precision — no silent loss)
 *   - `float4` / `float8` → `number` (IEEE 754 is the honest form)
 *   - `numeric` → `string` (arbitrary precision cannot survive
 *     `number`)
 *   - `boolean` → `boolean`
 *   - `json` / `jsonb` → parsed values, prototype-safe: own
 *     `__proto__` / `constructor.prototype` keys are STRIPPED
 *     (`PrototypeSafeJson`), so a stored document can never hand a
 *     pollution vector to a later merge — and a planted one can never
 *     break reads, which is why the action is strip, not reject
 *   - `text` / `varchar` / `bpchar` / `uuid` → `string` (identity,
 *     pinned so the contract is explicit)
 *
 * Deliberately NOT pinned, with reasons:
 *   - temporal types (`timestamptz`, `timestamp`, `date`) delegate to
 *     pg's own parser — battle-tested timezone/BC handling that a
 *     reimplementation would only put at risk; the contract stays
 *     that they arrive as `Date`;
 *   - `bytea` delegates — pg returns a `Buffer`, which IS a
 *     `Uint8Array`, and its parser handles both server output formats
 *     (`hex` and the legacy `escape`);
 *   - array types delegate — pg's array parsers apply the matching
 *     element conversions themselves; the JSON-carrying array types
 *     (`json[]` / `jsonb[]`, whose delegated parse runs pg's own
 *     per-element `JSON.parse`) are named in `JSON_ARRAY_OIDS` so the
 *     adapter sanitises their parsed elements with the same strip
 *     action — no JSON path into a row escapes the guard;
 *   - `citext` is an extension type whose OID is assigned per
 *     database, so it cannot be pinned statically (it arrives as
 *     `string` regardless).
 *
 * This class is pure and imports nothing from pg — the adapter wires
 * the pinned map in front of pg's registry, keeping the one-import
 * containment intact.
 */
export class PgTypeParsers
{
    private static readonly PINNED_TEXT_PARSERS: ReadonlyMap<number, (rawValue: string) => DatabaseValue> = new Map([
        // 16 = boolean. The server's text form is exactly "t" or "f".
        [16, (rawValue: string): DatabaseValue => rawValue === "t"],

        // 20 = int8, 1700 = numeric — precision-critical: stay strings.
        [20, (rawValue: string): DatabaseValue => rawValue],
        [1700, (rawValue: string): DatabaseValue => rawValue],

        // 21 = int2, 23 = int4 — always exact as numbers.
        [21, (rawValue: string): DatabaseValue => Number.parseInt(rawValue, 10)],
        [23, (rawValue: string): DatabaseValue => Number.parseInt(rawValue, 10)],

        // 700 = float4, 701 = float8.
        [700, (rawValue: string): DatabaseValue => Number.parseFloat(rawValue)],
        [701, (rawValue: string): DatabaseValue => Number.parseFloat(rawValue)],

        // 114 = json, 3802 = jsonb — parsed with the pollution vectors
        // stripped (see the class docblock).
        [114, (rawValue: string): DatabaseValue => PgTypeParsers.parseJsonSafely(rawValue)],
        [3802, (rawValue: string): DatabaseValue => PgTypeParsers.parseJsonSafely(rawValue)],

        // 25 = text, 1043 = varchar, 1042 = bpchar, 2950 = uuid — identity.
        [25, (rawValue: string): DatabaseValue => rawValue],
        [1043, (rawValue: string): DatabaseValue => rawValue],
        [1042, (rawValue: string): DatabaseValue => rawValue],
        [2950, (rawValue: string): DatabaseValue => rawValue],
    ]);

    /**
     * The array types whose DELEGATED parse produces JSON documents —
     * `199 = json[]`, `3807 = jsonb[]`. Their element parsing rides
     * pg's registry (see the class docblock), so the adapter applies
     * `sanitiseParsedJson` to the delegated result to keep the
     * prototype-pollution guarantee identical to the scalar
     * json / jsonb path.
     */
    public static readonly JSON_ARRAY_OIDS: ReadonlySet<number> = new Set([199, 3807]);

    /**
     * The pinned text-format parser for an OID, or `null` when the
     * type deliberately rides pg's own registry (see the class
     * docblock for which types and why).
     */
    public static pinnedTextParser(oid: number): ((rawValue: string) => DatabaseValue) | null
    {
        return PgTypeParsers.PINNED_TEXT_PARSERS.get(oid) ?? null;
    }

    /**
     * Strips, never rejects: a document planted in a stored row must
     * not be able to make that row unreadable, and with the vectors
     * removed there is nothing left to detonate in a later merge.
     *
     * Takes `unknown` because the delegated registry parsers are
     * untyped; their `json[]` / `jsonb[]` output is parsed JSON — the
     * `DatabaseValue` domain — which the cast states once, here.
     */
    public static sanitiseParsedJson(parsedValue: unknown): DatabaseValue
    {
        return PrototypeSafeJson.sanitise(parsedValue, { dangerousKeys: "strip" }) as DatabaseValue;
    }

    private static parseJsonSafely(rawValue: string): DatabaseValue
    {
        return PrototypeSafeJson.parse<DatabaseValue>(rawValue, { dangerousKeys: "strip" });
    }
}
