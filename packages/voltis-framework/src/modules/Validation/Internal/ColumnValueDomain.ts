import type { DeclaredDecode } from "@voltis/modules/Database/Schema/Types/DeclaredDecode";

/**
 * Whether a value fits a column's SQL type — checked before a database
 * rule queries. A value the server cannot read as the column's type
 * fails the statement (`22P02`, `22003`, `22021`), and inside a
 * transaction a failed statement aborts the caller's whole
 * transaction; a value outside the domain can't be stored either, so
 * no row holds it and the query has nothing to find.
 *
 * The domains follow the server's own input rules, tightened where the
 * driver would otherwise bend a value on its way out:
 *
 *  - `text`, `varchar`, `citext` and `uuid`: no NUL, which the server
 *    refuses, and well-formed UTF-16 — a lone surrogate has no UTF-8
 *    form, so it never reaches the server as written: it arrives
 *    silently as another string, with U+FFFD in its place;
 *  - `uuid`: PostgreSQL's `uuid_in` grammar — 32 hex digits, a hyphen
 *    allowed after any group of four, and optional matching braces;
 *  - `int2`, `int4` and `serial`: a safe integer within the type's range;
 *  - `int8` and `bigserial`: a safe integer when read as numbers, a
 *    decimal digit string within int8 when read as strings, and a
 *    bigint within int8 when read as bigints.
 */
export class ColumnValueDomain
{
    private static readonly UUID_INPUT: RegExp = /^(?:\{[0-9a-f]{4}(?:-?[0-9a-f]{4}){7}\}|[0-9a-f]{4}(?:-?[0-9a-f]{4}){7})$/i;
    private static readonly DECIMAL_DIGITS: RegExp = /^-?\d+$/;
    private static readonly LEADING_ZEROS: RegExp = /^0+(?=\d)/;
    private static readonly INT8_MINIMUM: bigint = -9_223_372_036_854_775_808n;
    private static readonly INT8_MAXIMUM: bigint = 9_223_372_036_854_775_807n;

    /** The digit count of int8's limits, -9223372036854775808 and 9223372036854775807. */
    private static readonly INT8_DIGIT_COUNT: number = 19;

    public static accepts(value: unknown, sqlType: string, decode: DeclaredDecode): boolean
    {
        switch (sqlType)
        {
            case "text":
            case "varchar":
            case "citext":
                return ColumnValueDomain.isStorableText(value);
            case "uuid":
                return ColumnValueDomain.isStorableText(value) && ColumnValueDomain.UUID_INPUT.test(value);
            case "int2":
                return ColumnValueDomain.isIntegerWithin(value, -32_768, 32_767);
            case "int4":
            case "serial":
                return ColumnValueDomain.isIntegerWithin(value, -2_147_483_648, 2_147_483_647);
            case "int8":
            case "bigserial":
                return ColumnValueDomain.isInt8(value, decode);
            default:
                return false;
        }
    }

    private static isStorableText(value: unknown): value is string
    {
        return typeof value === "string" && value.includes("\u0000") === false && value.isWellFormed();
    }

    private static isIntegerWithin(value: unknown, minimum: number, maximum: number): boolean
    {
        return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
    }

    private static isInt8(value: unknown, decode: DeclaredDecode): boolean
    {
        if (decode === "number")
        {
            return typeof value === "number" && Number.isSafeInteger(value);
        }

        if (decode === "bigint")
        {
            return typeof value === "bigint" && ColumnValueDomain.isWithinInt8(value);
        }

        return typeof value === "string" && ColumnValueDomain.isInt8DigitString(value);
    }

    /**
     * Decimal digits within int8. Leading zeros are read past, as the
     * server reads them, and digits beyond int8's count are refused
     * before `BigInt()` parses anything: its parse is quadratic in the
     * digit count and throws past a length the runtime sets, so input
     * of any length must cost one linear pass.
     */
    private static isInt8DigitString(value: string): boolean
    {
        if (ColumnValueDomain.DECIMAL_DIGITS.test(value) === false)
        {
            return false;
        }

        const isNegative = value.startsWith("-");
        const significantDigits = value.slice(isNegative ? 1 : 0).replace(ColumnValueDomain.LEADING_ZEROS, "");

        if (significantDigits.length > ColumnValueDomain.INT8_DIGIT_COUNT)
        {
            return false;
        }

        return ColumnValueDomain.isWithinInt8(BigInt(isNegative ? `-${significantDigits}` : significantDigits));
    }

    private static isWithinInt8(value: bigint): boolean
    {
        return value >= ColumnValueDomain.INT8_MINIMUM && value <= ColumnValueDomain.INT8_MAXIMUM;
    }
}
