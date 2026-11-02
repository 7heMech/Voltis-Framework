import { Instant } from "@voltis/modules/DateTime/Instant";
import { LocalDate } from "@voltis/modules/DateTime/LocalDate";
import { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";
import { LocalTime } from "@voltis/modules/DateTime/LocalTime";
import { DecodedServerText } from "@voltis/modules/Database/Drivers/DecodedServerText";
import { JsonNumberText } from "@voltis/modules/Database/Drivers/JsonNumberText";
import { PrototypeSafeJson } from "@voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";
import { UnrepresentableTemporalValueError } from "@voltis/modules/Database/Errors/UnrepresentableTemporalValueError";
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
 *   - temporal types → the framework's own datetime primitives,
 *     matched to what each column MEANS: `timestamptz` → `Instant`
 *     (an absolute point in time), `timestamp` → `LocalDateTime`
 *     (zone-free wall datetime), `date` → `LocalDate` (calendar
 *     date), `time` → `LocalTime` (wall time). A JS `Date` is an
 *     instant, so it is the honest form for none of the zone-free
 *     three — pg's own delegation builds local-zone `Date`s, which is
 *     the deployment-timezone day-off bug this pin closes. The text
 *     forms rely on the session's pinned `datestyle=ISO` (see
 *     `PgClientAdapter`); fractional seconds carry MILLISECOND
 *     precision (Postgres microseconds truncate — the primitives'
 *     resolution, documented in the type map); `infinity` /
 *     `-infinity`, BC dates, and any other unrepresentable form fail
 *     LOUD with `UnrepresentableTemporalValueError` — never a
 *     silently bent value
 *   - `text` / `varchar` / `bpchar` / `uuid` → `string` (identity,
 *     pinned so the contract is explicit)
 *
 * Deliberately NOT pinned, with reasons:
 *   - `bytea` delegates — pg returns a `Buffer`, which IS a
 *     `Uint8Array`, and its parser handles both server output formats
 *     (`hex` and the legacy `escape`);
 *   - array types delegate — pg's array parsers apply the matching
 *     element conversions themselves; two families are then CONVERTED
 *     by the adapter so no read path escapes its scalar contract: the
 *     JSON-carrying arrays (`json[]` / `jsonb[]`, named in
 *     `JSON_ARRAY_OIDS`) are prototype-safe-stripped, and the
 *     temporal arrays (`date[]` / `timestamp[]` / `timestamptz[]` /
 *     `time[]`, named in `TEMPORAL_ARRAY_OIDS`) have their delegated
 *     elements mapped onto the same datetime primitives as the
 *     scalars (`convertTemporalArrayValue`);
 *   - `timetz` stays delegated as its raw `string` — a time-of-day
 *     with an offset is a shape even Postgres's documentation
 *     discourages, and no primitive represents it honestly;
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

        // 1082 = date, 1083 = time, 1114 = timestamp, 1184 =
        // timestamptz — the framework's datetime primitives (see the
        // class docblock; unrepresentable values fail loud).
        [1082, (rawValue: string): DatabaseValue => PgTypeParsers.parseDateColumn(rawValue)],
        [1083, (rawValue: string): DatabaseValue => PgTypeParsers.parseTimeColumn(rawValue)],
        [1114, (rawValue: string): DatabaseValue => PgTypeParsers.parseTimestampColumn(rawValue)],
        [1184, (rawValue: string): DatabaseValue => PgTypeParsers.parseTimestamptzColumn(rawValue)],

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

    /** One `[lower:upper]` per dimension, then `=`, as `array_out` writes them. */
    private static readonly ARRAY_DIMENSIONS_PREFIX: RegExp = /^(?:\[-?\d+:-?\d+\])+=/;

    /**
     * The temporal array types — `1182 = date[]`, `1183 = time[]`,
     * `1115 = timestamp[]`, `1185 = timestamptz[]`. Their delegated
     * parse rides pg's registry (local-zone `Date` elements for the
     * first three families, strings for `time[]`), so the adapter
     * applies `convertTemporalArrayValue` to map every element onto
     * the same datetime primitive as the scalar column — no temporal
     * read path escapes the pinned contract.
     */
    public static readonly TEMPORAL_ARRAY_OIDS: ReadonlySet<number> = new Set([1182, 1183, 1115, 1185]);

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

    /**
     * A delegated `json[]` / `jsonb[]` parse, sanitised, with the array's
     * text recorded when an element decoded short of what it stores
     * (`DecodedServerText`): sanitising stripped a key from it, or it
     * holds a number no JavaScript number holds exactly, which
     * `parseElementTexts`, pg's parse of the same text as `text[]`,
     * hands over each element's JSON text to find.
     */
    public static sanitiseDelegatedJsonArray(
        rawValue: string,
        parseDelegated: (rawValue: string) => unknown,
        parseElementTexts: (rawValue: string) => unknown
    ): DatabaseValue
    {
        const sanitisedValue = PgTypeParsers.sanitiseParsedJson(parseDelegated(rawValue));
        const holdsInexactNumber = (): boolean => JsonNumberText.mayHoldInexactNumber(rawValue)
            && [parseElementTexts(rawValue)].flat(Infinity)
                .some((elementText) => typeof elementText === "string" && JsonNumberText.holdsInexactNumber(elementText));

        PgTypeParsers.recordWhenDecodedShort(sanitisedValue, rawValue, () => parseDelegated(rawValue), holdsInexactNumber);

        return sanitisedValue;
    }

    /**
     * Whether an array's text names its dimensions, which `array_out`
     * writes only when a lower bound is not 1 (`'[0:0]={owner}'`): the
     * bounds a decoded JavaScript array cannot hold.
     */
    public static hasExplicitArrayBounds(rawValue: string): boolean
    {
        return PgTypeParsers.ARRAY_DIMENSIONS_PREFIX.test(rawValue);
    }

    private static parseJsonSafely(rawValue: string): DatabaseValue
    {
        const sanitisedValue = PrototypeSafeJson.parse<DatabaseValue>(rawValue, { dangerousKeys: "strip" });

        PgTypeParsers.recordWhenDecodedShort(
            sanitisedValue,
            rawValue,
            () => JSON.parse(rawValue),
            () => JsonNumberText.holdsInexactNumber(rawValue)
        );

        return sanitisedValue;
    }

    /**
     * Records the text a sanitised value was parsed from when it decoded
     * short of what the server stores, so two stored documents that
     * decode equal stay two keys: stripping changed it, or it holds a
     * number no JavaScript number holds exactly. A stripped key is
     * spelled out in jsonb's text, which escapes only quotes,
     * backslashes and control characters, so text naming neither key
     * is never parsed a second time. A `json` column's text is kept as
     * written, and a key escaped there is not seen, but `json` has no
     * equality, so it is never a key.
     */
    private static recordWhenDecodedShort(
        sanitisedValue: DatabaseValue,
        rawValue: string,
        parseUnsanitised: () => unknown,
        holdsInexactNumber: () => boolean
    ): void
    {
        if (typeof sanitisedValue !== "object" || sanitisedValue === null)
        {
            return;
        }

        const mayHaveBeenStripped = rawValue.includes("__proto__") || rawValue.includes("constructor");

        if ((mayHaveBeenStripped && JSON.stringify(sanitisedValue) !== JSON.stringify(parseUnsanitised())) || holdsInexactNumber())
        {
            DecodedServerText.record(sanitisedValue, rawValue);
        }
    }

    private static parseDateColumn(rawValue: string): DatabaseValue
    {
        PgTypeParsers.rejectTemporalSpecials("date", rawValue);

        const parsed = LocalDate.tryParse(rawValue);

        if (parsed.isError())
        {
            throw new UnrepresentableTemporalValueError("date", rawValue, { cause: parsed.error });
        }

        return parsed.value;
    }

    private static parseTimeColumn(rawValue: string): DatabaseValue
    {
        // No specials to reject: `time` has no infinity or BC form —
        // but Postgres's legal `24:00:00` sits outside LocalTime's
        // 0–23h domain and fails loud here like any other
        // unrepresentable value.
        const parsed = LocalTime.tryParse(rawValue);

        if (parsed.isError())
        {
            throw new UnrepresentableTemporalValueError("time", rawValue, { cause: parsed.error });
        }

        return parsed.value;
    }

    private static parseTimestampColumn(rawValue: string): DatabaseValue
    {
        PgTypeParsers.rejectTemporalSpecials("timestamp", rawValue);

        const parsed = LocalDateTime.tryParse(rawValue.replace(" ", "T"));

        if (parsed.isError())
        {
            throw new UnrepresentableTemporalValueError("timestamp", rawValue, { cause: parsed.error });
        }

        return parsed.value;
    }

    private static parseTimestamptzColumn(rawValue: string): DatabaseValue
    {
        PgTypeParsers.rejectTemporalSpecials("timestamptz", rawValue);

        const parsed = Instant.tryFromIso(PgTypeParsers.normaliseInstantText(rawValue));

        if (parsed.isError())
        {
            throw new UnrepresentableTemporalValueError("timestamptz", rawValue, { cause: parsed.error });
        }

        return parsed.value;
    }

    /**
     * Postgres emits ISO instants as `2026-08-26 13:45:00.123456+00`:
     * a space separator, and a bare-hours offset when its minutes are
     * zero. `Instant` parses the strict `T` / `±HH:MM` form, so both
     * are normalised — pure text moves, never interpretation.
     */
    private static normaliseInstantText(rawValue: string): string
    {
        const isoSeparated = rawValue.replace(" ", "T");

        return /[+-]\d{2}$/.test(isoSeparated) ? `${isoSeparated}:00` : isoSeparated;
    }

    /**
     * `infinity` / `-infinity` and BC dates are real Postgres values
     * with no representation in the datetime primitives (their domain
     * starts at year 1). Rejected by exact shape BEFORE parsing, so
     * the error names the special rather than a generic parse failure.
     */
    private static rejectTemporalSpecials(postgresTypeName: string, rawValue: string): void
    {
        if (rawValue === "infinity" || rawValue === "-infinity" || rawValue.endsWith(" BC"))
        {
            throw new UnrepresentableTemporalValueError(postgresTypeName, rawValue);
        }
    }

    /**
     * Maps a delegated temporal-array parse onto the pinned scalar
     * contract, recursing into sub-arrays (Postgres arrays can be
     * multi-dimensional) and preserving NULL elements. pg's delegated
     * elements are local-zone `Date`s for the `Date`-family types —
     * the LOCAL component reads below are the exact inverse of that
     * construction, so the conversion is lossless in every process
     * timezone — and `±Infinity` numbers for the `infinity` specials,
     * which fail loud exactly like their scalar forms.
     */
    public static convertTemporalArrayValue(arrayOid: number, delegatedValue: unknown): DatabaseValue
    {
        if (delegatedValue === null)
        {
            return null;
        }

        if (Array.isArray(delegatedValue))
        {
            return delegatedValue.map(
                (elementValue) => PgTypeParsers.convertTemporalArrayValue(arrayOid, elementValue)
            );
        }

        return PgTypeParsers.convertTemporalArrayElement(arrayOid, delegatedValue);
    }

    private static convertTemporalArrayElement(arrayOid: number, elementValue: unknown): DatabaseValue
    {
        if (arrayOid === 1183)
        {
            // time[] elements delegate as identity strings — the
            // scalar time parser owns the conversion and its failure
            // shape.
            if (typeof elementValue === "string")
            {
                return PgTypeParsers.parseTimeColumn(elementValue);
            }

            throw new UnrepresentableTemporalValueError("time[]", String(elementValue));
        }

        const postgresTypeName = arrayOid === 1182 ? "date[]" : arrayOid === 1115 ? "timestamp[]" : "timestamptz[]";

        if (elementValue instanceof Date === false || Number.isNaN(elementValue.getTime()))
        {
            // pg hands the infinity specials over as ±Infinity numbers
            // — and anything else non-Date is equally outside the
            // pinned contract.
            throw new UnrepresentableTemporalValueError(postgresTypeName, String(elementValue));
        }

        if (elementValue.getFullYear() < 1)
        {
            // A BC date reaches an array as a negative-year Date —
            // rejected here so arrays refuse exactly what the scalar
            // parsers refuse.
            throw new UnrepresentableTemporalValueError(postgresTypeName, elementValue.toISOString());
        }

        if (arrayOid === 1182)
        {
            return LocalDate.of(elementValue.getFullYear(), elementValue.getMonth() + 1, elementValue.getDate());
        }

        if (arrayOid === 1115)
        {
            return LocalDateTime.of(
                elementValue.getFullYear(),
                elementValue.getMonth() + 1,
                elementValue.getDate(),
                elementValue.getHours(),
                elementValue.getMinutes(),
                elementValue.getSeconds(),
                elementValue.getMilliseconds()
            );
        }

        return Instant.fromDate(elementValue);
    }
}
