/**
 * Splits raw argv strings into a flat token stream for the
 * schema-driven parser. The tokeniser is deliberately dumb — it only
 * classifies token shapes; whether an option exists, takes a value, or
 * may be smushed is the parser's decision against the signature.
 *
 * A bare `--` terminator switches every remaining token to positional,
 * so values that look like options can still be passed literally.
 */
export const ArgvTokenKind = {
    LongOption: "long-option",
    ShortOption: "short-option",
    Positional: "positional",
} as const;

export type ArgvTokenKind = (typeof ArgvTokenKind)[keyof typeof ArgvTokenKind];

export type ArgvToken = {
    readonly kind: ArgvTokenKind;
    /** Option name without dashes (`queue` for `--queue`, `Q` for `-Q`). */
    readonly name: string | null;
    /** Value attached with `=` on the same token, when present. */
    readonly inlineValue: string | null;
    /**
     * A short token with trailing characters and no `=` separator
     * (`-Qredis`) — always a parse error per the option grammar, but
     * classified here so the parser can name it precisely.
     */
    readonly smushed: boolean;
    readonly raw: string;
};

export class ArgvTokeniser
{
    public static readonly displayName: string = "ArgvTokeniser";

    public tokenise(argumentVector: readonly string[]): readonly ArgvToken[]
    {
        const tokens: ArgvToken[] = [];
        let everythingIsPositional = false;

        for (const rawToken of argumentVector)
        {
            if (everythingIsPositional)
            {
                tokens.push(this.positionalToken(rawToken));
                continue;
            }

            if (rawToken === "--")
            {
                everythingIsPositional = true;
                continue;
            }

            if (rawToken.startsWith("--"))
            {
                tokens.push(this.longOptionToken(rawToken));
                continue;
            }

            if (rawToken.startsWith("-") && rawToken.length > 1)
            {
                tokens.push(this.shortOptionToken(rawToken));
                continue;
            }

            tokens.push(this.positionalToken(rawToken));
        }

        return tokens;
    }

    private longOptionToken(rawToken: string): ArgvToken
    {
        const withoutDashes = rawToken.slice(2);
        const equalsIndex = withoutDashes.indexOf("=");

        if (equalsIndex === -1)
        {
            return {
                kind: ArgvTokenKind.LongOption,
                name: withoutDashes,
                inlineValue: null,
                smushed: false,
                raw: rawToken,
            };
        }

        return {
            kind: ArgvTokenKind.LongOption,
            name: withoutDashes.slice(0, equalsIndex),
            inlineValue: withoutDashes.slice(equalsIndex + 1),
            smushed: false,
            raw: rawToken,
        };
    }

    private shortOptionToken(rawToken: string): ArgvToken
    {
        // String iteration is code-point-aware, so the shortcut is the
        // whole first character after the dash — a charAt/slice split
        // would cut a surrogate pair in half and leak a lone surrogate
        // (mojibake on UTF-8 output) into parse issues that embed the
        // name, e.g. the smushed-option suggestion for `-🙂value`.
        const afterDash = rawToken.slice(1);
        const [shortcut = ""] = afterDash;
        const remainder = afterDash.slice(shortcut.length);

        if (remainder.length === 0)
        {
            return {
                kind: ArgvTokenKind.ShortOption,
                name: shortcut,
                inlineValue: null,
                smushed: false,
                raw: rawToken,
            };
        }

        if (remainder.startsWith("="))
        {
            return {
                kind: ArgvTokenKind.ShortOption,
                name: shortcut,
                inlineValue: remainder.slice(1),
                smushed: false,
                raw: rawToken,
            };
        }

        return {
            kind: ArgvTokenKind.ShortOption,
            name: shortcut,
            inlineValue: null,
            smushed: true,
            raw: rawToken,
        };
    }

    private positionalToken(rawToken: string): ArgvToken
    {
        return {
            kind: ArgvTokenKind.Positional,
            name: null,
            inlineValue: null,
            smushed: false,
            raw: rawToken,
        };
    }
}
