/** The engine's raw JSON values, which TypeScript's library does not declare yet. */
type RawJsonSupport = {
    readonly rawJSON: (jsonText: string) => object;
    readonly isRawJSON: (value: unknown) => boolean;
};

/** The source text JSON.parse hands a reviver for a primitive value. */
type ReviverContext = { readonly source?: string };

/**
 * A JSON number's text against the JavaScript number it decodes to. A
 * number holds about 15 to 17 significant digits and a finite range,
 * so `12345678901234567890` decodes to the number that writes back as
 * `12345678901234567000`, `1e400` to `Infinity`, which writes back as
 * `null`, and `1e-400` to `0`: a document holding one is read as
 * another document. A number whose text names the value it writes back
 * as is held exactly, however its text is spelled: `1.10` writes back
 * as `1.1`, the same value.
 */
export class JsonNumberText
{
    public static readonly displayName: string = "JsonNumberText";

    /**
     * Sixteen digits, with at most one point among them: a number held
     * to fifteen significant digits always decodes and writes back as
     * the same value, and jsonb writes every number out in full, never
     * with an exponent.
     */
    private static readonly SIXTEEN_DIGITS: RegExp = /\d(?:\.?\d){15}/;

    private static readonly NUMBER_TEXT: RegExp = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

    /** Whether `decodedNumber`, decoded from `sourceText`, writes back as the value the text names. */
    public static isHeldExactly(sourceText: string, decodedNumber: number): boolean
    {
        return Number.isFinite(decodedNumber) && JsonNumberText.valueOf(sourceText) === JsonNumberText.valueOf(JSON.stringify(decodedNumber));
    }

    /**
     * Whether a text could hold a number no JavaScript number holds
     * exactly, which it can only by holding sixteen digits: the cheap
     * test, before any parse.
     */
    public static mayHoldInexactNumber(text: string): boolean
    {
        return JsonNumberText.SIXTEEN_DIGITS.test(text);
    }

    /** Whether a JSON text holds a number no JavaScript number holds exactly. */
    public static holdsInexactNumber(jsonText: string): boolean
    {
        if (JsonNumberText.mayHoldInexactNumber(jsonText) === false)
        {
            return false;
        }

        let holdsInexactNumber = false;

        JSON.parse(jsonText, (_key: string, value: unknown, context?: ReviverContext) =>
        {
            if (typeof value === "number" && JsonNumberText.isHeldExactly(context?.source ?? "", value) === false)
            {
                holdsInexactNumber = true;
            }

            return value;
        });

        return holdsInexactNumber;
    }

    /**
     * `jsonText` parsed with every key kept, `__proto__` included, and
     * each number no JavaScript number holds exactly as a raw JSON
     * value of its text, which `JSON.stringify()` writes out as it was
     * stored. For the ORM's own key cells alone: the keys a read strips
     * are kept here.
     */
    public static parseExactly(jsonText: string): unknown
    {
        return JSON.parse(jsonText, (_key: string, value: unknown, context?: ReviverContext) =>
            typeof value === "number" && JsonNumberText.isHeldExactly(context?.source ?? "", value) === false
                ? JsonNumberText.rawJson().rawJSON(context?.source ?? "")
                : value
        );
    }

    /** The text of a raw JSON number `parseExactly()` made, or `null` for any other value. */
    public static rawNumberTextOf(value: unknown): string | null
    {
        return JsonNumberText.rawJson().isRawJSON(value) ? (value as { readonly rawJSON: string }).rawJSON : null;
    }

    /**
     * A JSON number's value, as its sign, its significant digits and the
     * power of ten after them, so two spellings of one value meet.
     */
    private static valueOf(numberText: string): string
    {
        const parts = JsonNumberText.NUMBER_TEXT.exec(numberText);

        if (parts === null)
        {
            return "not a number";
        }

        const [, sign = "", integerDigits = "", fractionDigits = "", exponent = "0"] = parts;
        const digits = `${integerDigits}${fractionDigits}`.replace(/^0+/, "");

        if (digits === "")
        {
            return "0";
        }

        const significantDigits = digits.replace(/0+$/, "");
        const powerOfTen = Number(exponent) - fractionDigits.length + (digits.length - significantDigits.length);

        return `${sign}${significantDigits}e${powerOfTen}`;
    }

    private static rawJson(): RawJsonSupport
    {
        return JSON as unknown as RawJsonSupport;
    }
}
