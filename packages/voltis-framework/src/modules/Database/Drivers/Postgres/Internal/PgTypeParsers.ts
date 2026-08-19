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
 *   - `json` / `jsonb` → parsed values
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
 *     element conversions themselves;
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

        // 114 = json, 3802 = jsonb.
        [114, (rawValue: string): DatabaseValue => JSON.parse(rawValue) as DatabaseValue],
        [3802, (rawValue: string): DatabaseValue => JSON.parse(rawValue) as DatabaseValue],

        // 25 = text, 1043 = varchar, 1042 = bpchar, 2950 = uuid — identity.
        [25, (rawValue: string): DatabaseValue => rawValue],
        [1043, (rawValue: string): DatabaseValue => rawValue],
        [1042, (rawValue: string): DatabaseValue => rawValue],
        [2950, (rawValue: string): DatabaseValue => rawValue],
    ]);

    /**
     * The pinned text-format parser for an OID, or `null` when the
     * type deliberately rides pg's own registry (see the class
     * docblock for which types and why).
     */
    public static pinnedTextParser(oid: number): ((rawValue: string) => DatabaseValue) | null
    {
        return PgTypeParsers.PINNED_TEXT_PARSERS.get(oid) ?? null;
    }
}
