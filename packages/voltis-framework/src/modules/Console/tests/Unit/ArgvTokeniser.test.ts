import { describe, expect, test } from "bun:test";

import { ArgvTokeniser, ArgvTokenKind, type ArgvToken } from "@voltis/modules/Console/Parsing/ArgvTokeniser";

/**
 * Shape-level coverage for the deliberately dumb tokeniser: it only
 * classifies token shapes (long option, short option, positional) and
 * splits inline `=` values — whether an option exists or may take a
 * value is the signature parser's decision, so tokens like `-5` or
 * `--frobnicate` classify by shape alone here.
 */
function expectPositional(token: ArgvToken | undefined, raw: string): void
{
    expect(token).toBeDefined();
    expect(token?.kind).toBe(ArgvTokenKind.Positional);
    expect(token?.raw).toBe(raw);
    expect(token?.name).toBeNull();
    expect(token?.inlineValue).toBeNull();
    expect(token?.smushed).toBe(false);
}

describe("ArgvTokeniser", () => {
    const tokeniser = new ArgvTokeniser();

    describe("basic shape classification", () => {
        test("an empty argv produces an empty token stream", () => {
            expect(tokeniser.tokenise([])).toEqual([]);
        });

        test("bare words are positionals with the raw text preserved and no option fields set", () => {
            const tokens = tokeniser.tokenise(["email:send", "42"]);

            expect(tokens).toHaveLength(2);
            expectPositional(tokens[0], "email:send");
            expectPositional(tokens[1], "42");
        });

        test("a double-dash token is a long option named without its dashes", () => {
            const tokens = tokeniser.tokenise(["--queue"]);

            expect(tokens).toHaveLength(1);
            expect(tokens[0]?.kind).toBe(ArgvTokenKind.LongOption);
            expect(tokens[0]?.name).toBe("queue");
            expect(tokens[0]?.inlineValue).toBeNull();
            expect(tokens[0]?.smushed).toBe(false);
            expect(tokens[0]?.raw).toBe("--queue");
        });

        test("a single-dash token with one trailing character is a short option named by that character", () => {
            const tokens = tokeniser.tokenise(["-Q"]);

            expect(tokens).toHaveLength(1);
            expect(tokens[0]?.kind).toBe(ArgvTokenKind.ShortOption);
            expect(tokens[0]?.name).toBe("Q");
            expect(tokens[0]?.inlineValue).toBeNull();
            expect(tokens[0]?.smushed).toBe(false);
        });

        test("a lone '-' is a positional, not an option (the conventional stdin placeholder)", () => {
            const tokens = tokeniser.tokenise(["-"]);

            expect(tokens).toHaveLength(1);
            expectPositional(tokens[0], "-");
        });

        test("an empty-string argv entry is a positional preserving the empty string", () => {
            const tokens = tokeniser.tokenise([""]);

            expect(tokens).toHaveLength(1);
            expectPositional(tokens[0], "");
        });

        test("a digit after a single dash (-5) classifies as a short option — negative-number semantics are the parser's call", () => {
            const tokens = tokeniser.tokenise(["-5"]);

            expect(tokens).toHaveLength(1);
            expect(tokens[0]?.kind).toBe(ArgvTokenKind.ShortOption);
            expect(tokens[0]?.name).toBe("5");
            expect(tokens[0]?.smushed).toBe(false);
        });
    });

    describe("inline value splitting on '='", () => {
        test("--key=value splits into the name and the attached value", () => {
            const tokens = tokeniser.tokenise(["--outdir=dist"]);

            expect(tokens[0]?.kind).toBe(ArgvTokenKind.LongOption);
            expect(tokens[0]?.name).toBe("outdir");
            expect(tokens[0]?.inlineValue).toBe("dist");
            expect(tokens[0]?.raw).toBe("--outdir=dist");
        });

        test("only the first '=' splits — the value keeps every later '=' verbatim", () => {
            const tokens = tokeniser.tokenise(["--filter=key=value"]);

            expect(tokens[0]?.name).toBe("filter");
            expect(tokens[0]?.inlineValue).toBe("key=value");
        });

        test("a trailing '=' with nothing after it yields an empty-string inline value, not null", () => {
            const tokens = tokeniser.tokenise(["--outdir="]);

            expect(tokens[0]?.name).toBe("outdir");
            expect(tokens[0]?.inlineValue).toBe("");
        });

        test("--=value classifies as a long option with an empty name — rejecting it is the parser's job", () => {
            const tokens = tokeniser.tokenise(["--=value"]);

            expect(tokens[0]?.kind).toBe(ArgvTokenKind.LongOption);
            expect(tokens[0]?.name).toBe("");
            expect(tokens[0]?.inlineValue).toBe("value");
        });

        test("-Q=redis attaches the inline value to the shortcut without smushing", () => {
            const tokens = tokeniser.tokenise(["-Q=redis"]);

            expect(tokens[0]?.kind).toBe(ArgvTokenKind.ShortOption);
            expect(tokens[0]?.name).toBe("Q");
            expect(tokens[0]?.inlineValue).toBe("redis");
            expect(tokens[0]?.smushed).toBe(false);
        });

        test("-Q= yields an empty-string inline value on the shortcut", () => {
            const tokens = tokeniser.tokenise(["-Q="]);

            expect(tokens[0]?.name).toBe("Q");
            expect(tokens[0]?.inlineValue).toBe("");
            expect(tokens[0]?.smushed).toBe(false);
        });

        test("a shortcut value containing '=' survives intact (-Q=a=b)", () => {
            const tokens = tokeniser.tokenise(["-Q=a=b"]);

            expect(tokens[0]?.name).toBe("Q");
            expect(tokens[0]?.inlineValue).toBe("a=b");
        });
    });

    describe("smushed short options", () => {
        test("-Qredis is flagged smushed with the shortcut isolated and no inline value", () => {
            const tokens = tokeniser.tokenise(["-Qredis"]);

            expect(tokens[0]?.kind).toBe(ArgvTokenKind.ShortOption);
            expect(tokens[0]?.name).toBe("Q");
            expect(tokens[0]?.inlineValue).toBeNull();
            expect(tokens[0]?.smushed).toBe(true);
            expect(tokens[0]?.raw).toBe("-Qredis");
        });

        test("stacked verbosity shapes like -vv are smushed to the tokeniser — global-flag extraction happens before tokenisation", () => {
            const tokens = tokeniser.tokenise(["-vv"]);

            expect(tokens[0]?.kind).toBe(ArgvTokenKind.ShortOption);
            expect(tokens[0]?.name).toBe("v");
            expect(tokens[0]?.smushed).toBe(true);
        });

        test("a multi-code-unit character after the dash is taken whole — the name is never a lone surrogate", () => {
            // Regression: "🙂" is a surrogate pair, and a charAt/slice
            // split used to isolate the high surrogate as the name and
            // read the low surrogate as smushed trailing text — the lone
            // surrogate then rendered as U+FFFD mojibake in parse-issue
            // messages that embed the name. The split is code-point-aware,
            // so the whole emoji is the name and nothing trails it.
            const tokens = tokeniser.tokenise(["-\u{1F642}"]);

            expect(tokens[0]?.kind).toBe(ArgvTokenKind.ShortOption);
            expect(tokens[0]?.smushed).toBe(false);
            expect(tokens[0]?.name).toBe("\u{1F642}");
            expect(tokens[0]?.name?.isWellFormed()).toBe(true);
            expect(tokens[0]?.raw).toBe("-\u{1F642}");
        });

        test("an emoji shortcut with smushed trailing text keeps the whole emoji as the name and the tail as the smushed remainder", () => {
            const tokens = tokeniser.tokenise(["-\u{1F642}redis"]);

            expect(tokens[0]?.kind).toBe(ArgvTokenKind.ShortOption);
            expect(tokens[0]?.smushed).toBe(true);
            expect(tokens[0]?.name).toBe("\u{1F642}");
            expect(tokens[0]?.name?.isWellFormed()).toBe(true);
        });

        test("an emoji shortcut with an inline =value splits cleanly at the equals sign", () => {
            const tokens = tokeniser.tokenise(["-\u{1F642}=redis"]);

            expect(tokens[0]?.kind).toBe(ArgvTokenKind.ShortOption);
            expect(tokens[0]?.smushed).toBe(false);
            expect(tokens[0]?.name).toBe("\u{1F642}");
            expect(tokens[0]?.inlineValue).toBe("redis");
        });
    });

    describe("the -- terminator", () => {
        test("the terminator itself never appears as a token", () => {
            expect(tokeniser.tokenise(["--"])).toEqual([]);
        });

        test("every token after -- is positional verbatim, including flag-shaped ones", () => {
            const tokens = tokeniser.tokenise(["build", "--", "--minify", "-Q", "-Qredis", "-"]);

            expect(tokens).toHaveLength(5);
            expectPositional(tokens[0], "build");
            expectPositional(tokens[1], "--minify");
            expectPositional(tokens[2], "-Q");
            expectPositional(tokens[3], "-Qredis");
            expectPositional(tokens[4], "-");
        });

        test("a --key=value token after the terminator is not split — the raw text is the positional", () => {
            const tokens = tokeniser.tokenise(["--", "--outdir=dist"]);

            expect(tokens).toHaveLength(1);
            expectPositional(tokens[0], "--outdir=dist");
        });

        test("a second -- after the terminator is a literal positional '--'", () => {
            const tokens = tokeniser.tokenise(["--", "--"]);

            expect(tokens).toHaveLength(1);
            expectPositional(tokens[0], "--");
        });

        test("options before the terminator still classify as options", () => {
            const tokens = tokeniser.tokenise(["--minify", "--", "--minify"]);

            expect(tokens).toHaveLength(2);
            expect(tokens[0]?.kind).toBe(ArgvTokenKind.LongOption);
            expect(tokens[1]?.kind).toBe(ArgvTokenKind.Positional);
        });
    });

    describe("adversarial values survive verbatim", () => {
        test("emoji inline values pass through without surrogate-pair corruption", () => {
            const tokens = tokeniser.tokenise(["--name=\u{1F642}\u{1F44D}"]);

            expect(tokens[0]?.inlineValue).toBe("\u{1F642}\u{1F44D}");
            // Two surrogate pairs — four UTF-16 code units — pin against silent mangling.
            expect(tokens[0]?.inlineValue?.length).toBe(4);
        });

        test("a combining mark in a value is not normalised — the decomposed form is preserved byte-for-byte", () => {
            const decomposed = "e\u0301";

            const tokens = tokeniser.tokenise([`--name=${decomposed}`]);

            expect(tokens[0]?.inlineValue).toBe(decomposed);
            expect(tokens[0]?.inlineValue?.length).toBe(2);
            expect(tokens[0]?.inlineValue?.charCodeAt(1)).toBe(0x0301);
        });

        test("control characters in values pass through untouched", () => {
            const withControls = "a\x00b\x7Fc";

            const tokens = tokeniser.tokenise([`--name=${withControls}`]);

            expect(tokens[0]?.inlineValue).toBe(withControls);
            expect(tokens[0]?.inlineValue?.charCodeAt(1)).toBe(0);
            expect(tokens[0]?.inlineValue?.charCodeAt(3)).toBe(0x7F);
        });

        test("a very long token round-trips without truncation as a positional and as an inline value", () => {
            const longValue = "x".repeat(10_000);

            const tokens = tokeniser.tokenise([longValue, `--name=${longValue}`]);

            expect(tokens[0]?.kind).toBe(ArgvTokenKind.Positional);
            expect(tokens[0]?.raw).toBe(longValue);
            expect(tokens[1]?.inlineValue).toBe(longValue);
        });

        test("an argv entry containing spaces stays one positional token — tokenisation never re-splits shell words", () => {
            const tokens = tokeniser.tokenise(["hello world"]);

            expect(tokens).toHaveLength(1);
            expectPositional(tokens[0], "hello world");
        });
    });
});
