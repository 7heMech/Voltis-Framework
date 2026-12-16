import type { DeclaredDecode } from "#voltis/modules/Database/Schema/Types/DeclaredDecode";
import type { KeyInputVerdict } from "#voltis/modules/Database/Schema/Types/KeyInputVerdict";

/** A base the server's integer input reads: 16, 8 or 2 under a prefix, and 10 without one. */
type IntegerInputRadix = 2 | 8 | 10 | 16;

/**
 * Whether a value fits a column's SQL type, judged before any SQL runs.
 * A value the server cannot read as the column's type fails the
 * statement (`22P02`, `22003`, `22021`), and inside a transaction a
 * failed statement aborts the caller's whole transaction; a value
 * outside the domain can't be stored either, so no row holds it and a
 * query for it has nothing to find. Two modes judge two kinds of
 * input.
 *
 * `accepts()` judges a value a database validation rule checks, against
 * the domains below — the server's own input rules, tightened where the
 * driver would otherwise bend a value on its way out, and to the one
 * kind the field hands over:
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
 *
 * `judgeKeyInput()` judges a finder's key cell as the server reads the
 * text the driver sends for it, with no canonical form: any spelling
 * the server reads is `readable`, so a key is never reported missing
 * because of how it was written, while a cell that is not a string, a
 * number, a bigint or a boolean is `unreadable` for every type it
 * models, whatever its string form, since the finders take no such
 * cell as a key of these columns. `storedFormOfKey()` gives the one
 * form the server stores such a key in and hands back, which the commit
 * matches the keys an INSERT returns by.
 */
export class ColumnValueDomain
{
    public static readonly displayName: string = "ColumnValueDomain";

    private static readonly UUID_INPUT: RegExp = /^(?:\{[0-9a-f]{4}(?:-?[0-9a-f]{4}){7}\}|[0-9a-f]{4}(?:-?[0-9a-f]{4}){7})$/i;
    private static readonly DECIMAL_DIGITS: RegExp = /^-?\d+$/;
    private static readonly LEADING_ZEROS: RegExp = /^0+(?=\d)/;
    private static readonly INT2_MINIMUM: bigint = -32_768n;
    private static readonly INT2_MAXIMUM: bigint = 32_767n;
    private static readonly INT4_MINIMUM: bigint = -2_147_483_648n;
    private static readonly INT4_MAXIMUM: bigint = 2_147_483_647n;
    private static readonly INT8_MINIMUM: bigint = -9_223_372_036_854_775_808n;
    private static readonly INT8_MAXIMUM: bigint = 9_223_372_036_854_775_807n;

    /** The digit count of int8's limits, -9223372036854775808 and 9223372036854775807. */
    private static readonly INT8_DIGIT_COUNT: number = 19;

    /**
     * The most significant digits an integer the server reads can have
     * in each base: those of 2^63, the magnitude of int8's minimum. A
     * longer run of digits overflows every integer type.
     */
    private static readonly MOST_SIGNIFICANT_DIGITS: Readonly<Record<IntegerInputRadix, number>> = {
        2: 64,
        8: 22,
        10: 19,
        16: 16,
    };

    /** The characters C's `isspace()` reads as whitespace, which the server's integer input skips around a number. */
    private static readonly INTEGER_INPUT_WHITESPACE: ReadonlySet<string> = new Set([" ", "\t", "\n", "\v", "\f", "\r"]);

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

    /**
     * Whether a finder takes a key cell as a key of a column of
     * `sqlType`. A string, a number, a bigint or a boolean is judged as
     * the server reads the text the driver sends for it: a string as
     * written, and the others as `String()` writes them.
     *
     *  - `int2`, `int4`, `serial`, `int8` and `bigserial`: the integer
     *    input rules of PostgreSQL 18, the supported floor — whitespace
     *    around the number, one sign, decimal digits or a `0x`, `0o` or
     *    `0b` prefix with its digits, single underscores between digits
     *    — and the type's range;
     *  - `uuid`: the `uuid_in` grammar `accepts()` uses;
     *  - `text`, `varchar` and `citext`: any string but one holding a
     *    NUL or a lone surrogate, which no text column can store.
     *
     * For these types a cell of any other kind — an array, a `Date`,
     * bytes, any other object — is `unreadable` whatever its string
     * form. That is the finders' rule, wider than the server's: an
     * integer or uuid column refuses an array, which the driver sends as
     * an array literal, and a `Date`, sent as a timestamp, while bytes,
     * sent in binary, may be a value of any of these types, and a text
     * column reads an array literal or a timestamp as text. Any other
     * type is `unjudged`, whatever the cell, so the query builder's
     * value checks and the server decide.
     */
    public static judgeKeyInput(cell: unknown, sqlType: string): KeyInputVerdict
    {
        const inputText = ColumnValueDomain.keyInputText(cell);

        switch (sqlType)
        {
            case "text":
            case "varchar":
            case "citext":
                return ColumnValueDomain.verdict(inputText !== null && ColumnValueDomain.isStorableText(inputText));
            case "uuid":
                return ColumnValueDomain.verdict(inputText !== null && ColumnValueDomain.UUID_INPUT.test(inputText));
            case "int2":
                return ColumnValueDomain.verdict(
                    inputText !== null && ColumnValueDomain.readsAsIntegerWithin(inputText, ColumnValueDomain.INT2_MINIMUM, ColumnValueDomain.INT2_MAXIMUM)
                );
            case "int4":
            case "serial":
                return ColumnValueDomain.verdict(
                    inputText !== null && ColumnValueDomain.readsAsIntegerWithin(inputText, ColumnValueDomain.INT4_MINIMUM, ColumnValueDomain.INT4_MAXIMUM)
                );
            case "int8":
            case "bigserial":
                return ColumnValueDomain.verdict(
                    inputText !== null && ColumnValueDomain.readsAsIntegerWithin(inputText, ColumnValueDomain.INT8_MINIMUM, ColumnValueDomain.INT8_MAXIMUM)
                );
            default:
                return "unjudged";
        }
    }

    /**
     * The text the server stores, and hands back, for a key cell it reads
     * as input for its column, for the types `judgeKeyInput()` models: a
     * uuid lowercased, without braces, in its 8-4-4-4-12 groups; an
     * integer in plain decimal, without whitespace, a `+`, a prefix,
     * underscores or leading zeros; text as written. `null` for a cell
     * the judge finds `unreadable` — one the server would refuse, or one
     * that is not a string, a number, a bigint or a boolean — and for one
     * of a type the judge does not model; such a cell is compared as
     * given. So an uppercase uuid, or `"007"` for an integer key, is the
     * same key as the server's own spelling of it.
     */
    public static storedFormOfKey(cell: unknown, sqlType: string): string | null
    {
        const inputText = ColumnValueDomain.keyInputText(cell);

        if (inputText === null || ColumnValueDomain.judgeKeyInput(inputText, sqlType) !== "readable")
        {
            return null;
        }

        switch (sqlType)
        {
            case "uuid":
                return ColumnValueDomain.storedFormOfUuid(inputText);
            case "int2":
            case "int4":
            case "serial":
            case "int8":
            case "bigserial":
            {
                const integer = ColumnValueDomain.readIntegerInput(inputText);

                return integer === null ? null : String(integer);
            }
            default:
                return inputText;
        }
    }

    /** A uuid the `uuid_in` grammar reads, as the server writes it out. */
    private static storedFormOfUuid(inputText: string): string
    {
        const hexDigits = inputText.replace(/[{}-]/g, "").toLowerCase();

        return [
            hexDigits.slice(0, 8),
            hexDigits.slice(8, 12),
            hexDigits.slice(12, 16),
            hexDigits.slice(16, 20),
            hexDigits.slice(20),
        ].join("-");
    }

    private static verdict(isReadable: boolean): KeyInputVerdict
    {
        return isReadable ? "readable" : "unreadable";
    }

    /**
     * The text the driver sends for a key cell that is a string, a
     * number, a bigint or a boolean, or `null` for a cell of any other
     * kind, which the key mode finds unreadable for every type it
     * models.
     */
    private static keyInputText(cell: unknown): string | null
    {
        switch (typeof cell)
        {
            case "string":
                return cell;
            case "number":
            case "bigint":
            case "boolean":
                return String(cell);
            default:
                return null;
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

    /** Whether the server's integer input reads `inputText` as an integer from `minimum` to `maximum`. */
    private static readsAsIntegerWithin(inputText: string, minimum: bigint, maximum: bigint): boolean
    {
        const integer = ColumnValueDomain.readIntegerInput(inputText);

        return integer !== null && integer >= minimum && integer <= maximum;
    }

    /**
     * The integer the server's integer input reads from `inputText`, or
     * `null` when it refuses the text's syntax or the number overflows
     * every integer type. One linear pass, as the server's own parse is:
     *
     *  - whitespace before and after the number, and one `+` or `-`;
     *  - a `0x`, `0o` or `0b` prefix, any case, for base 16, 8 or 2;
     *  - at least one digit, with single underscores between digits —
     *    and, after a prefix, before the first digit too;
     *  - leading zeros read past, so they never count towards a type's
     *    digits.
     */
    private static readIntegerInput(inputText: string): bigint | null
    {
        let position = ColumnValueDomain.skipIntegerInputWhitespace(inputText, 0);
        const sign = inputText.charAt(position);
        const isNegative = sign === "-";

        if (sign === "-" || sign === "+")
        {
            position += 1;
        }

        const radix = ColumnValueDomain.radixOfPrefix(inputText, position);

        if (radix !== 10)
        {
            position += 2;
        }

        const mostSignificantDigits = ColumnValueDomain.MOST_SIGNIFICANT_DIGITS[radix];
        const firstDigitPosition = position;
        let significantDigits = "";
        let digitCount = 0;

        while (position < inputText.length)
        {
            const character = inputText.charAt(position);

            if (ColumnValueDomain.isDigitOfRadix(character, radix))
            {
                position += 1;
                digitCount += 1;

                if (significantDigits.length > 0 || character !== "0")
                {
                    significantDigits += character;

                    if (significantDigits.length > mostSignificantDigits)
                    {
                        return null;
                    }
                }

                continue;
            }

            if (character !== "_")
            {
                break;
            }

            // An underscore sits between digits: never first in a decimal
            // number, and always followed by a digit.
            const isFirstOfDecimal = radix === 10 && position === firstDigitPosition;

            if (isFirstOfDecimal || ColumnValueDomain.isDigitOfRadix(inputText.charAt(position + 1), radix) === false)
            {
                return null;
            }

            position += 1;
        }

        if (digitCount === 0 || ColumnValueDomain.skipIntegerInputWhitespace(inputText, position) !== inputText.length)
        {
            return null;
        }

        const magnitude = significantDigits === "" ? 0n : BigInt(`${ColumnValueDomain.prefixOfRadix(radix)}${significantDigits}`);

        return isNegative ? -magnitude : magnitude;
    }

    private static skipIntegerInputWhitespace(inputText: string, startPosition: number): number
    {
        let position = startPosition;

        while (position < inputText.length && ColumnValueDomain.INTEGER_INPUT_WHITESPACE.has(inputText.charAt(position)))
        {
            position += 1;
        }

        return position;
    }

    /** The base a `0x`, `0o` or `0b` prefix at `position` names, or 10 when there is none. */
    private static radixOfPrefix(inputText: string, position: number): IntegerInputRadix
    {
        if (inputText.charAt(position) !== "0")
        {
            return 10;
        }

        switch (inputText.charAt(position + 1))
        {
            case "x":
            case "X":
                return 16;
            case "o":
            case "O":
                return 8;
            case "b":
            case "B":
                return 2;
            default:
                return 10;
        }
    }

    /** The prefix `BigInt()` reads a base's digits under. */
    private static prefixOfRadix(radix: IntegerInputRadix): string
    {
        switch (radix)
        {
            case 16:
                return "0x";
            case 8:
                return "0o";
            case 2:
                return "0b";
            case 10:
                return "";
        }
    }

    /** Whether `character`, one character or none, is a digit of `radix`. */
    private static isDigitOfRadix(character: string, radix: IntegerInputRadix): boolean
    {
        switch (radix)
        {
            case 16:
                return (character >= "0" && character <= "9")
                    || (character >= "a" && character <= "f")
                    || (character >= "A" && character <= "F");
            case 10:
                return character >= "0" && character <= "9";
            case 8:
                return character >= "0" && character <= "7";
            case 2:
                return character === "0" || character === "1";
        }
    }
}
