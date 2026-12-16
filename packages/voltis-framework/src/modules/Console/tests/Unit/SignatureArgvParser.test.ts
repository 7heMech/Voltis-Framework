import { describe, expect, test } from "bun:test";

import { SignatureArgvParser } from "#voltis/modules/Console/Parsing/SignatureArgvParser";
import { SignatureParseIssueKind } from "#voltis/modules/Console/Parsing/SignatureParseIssue";
import { defineSignature } from "#voltis/modules/Console/Signature/CommandSignature";

/**
 * Parse-level coverage for the schema-driven argv parser, including
 * the grammar cases previously pinned by the retired CommandDispatcher
 * suite (missing option values, unknown flags, `--outdir=` forms, and
 * flag combinations for `voltis build`).
 */
describe("SignatureArgvParser", () => {
    const parser = new SignatureArgvParser();

    const buildLikeSignature = defineSignature("build")
        .flag("minify")
        .flag("compile")
        .option("outdir", { default: "dist" });

    describe("valued option forms", () => {
        test("accepts the space-separated form (--outdir build-output)", () => {
            const outcome = parser.parse(buildLikeSignature, ["--outdir", "build-output"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.outdir).toBe("build-output");
        });

        test("accepts the inline form (--outdir=build-output)", () => {
            const outcome = parser.parse(buildLikeSignature, ["--outdir=build-output"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.outdir).toBe("build-output");
        });

        test("accepts shortcut forms (-Q redis and -Q=redis)", () => {
            const signature = defineSignature("email:send").option("queue", { shortcut: "Q" });

            const spaced = parser.parse(signature, ["-Q", "redis"]);
            const inline = parser.parse(signature, ["-Q=redis"]);

            expect(spaced.issues).toHaveLength(0);
            expect(spaced.values.queue).toBe("redis");
            expect(inline.issues).toHaveLength(0);
            expect(inline.values.queue).toBe("redis");
        });

        test("a shell-quoted value with spaces is one argv token and round-trips byte-for-byte in both forms", () => {
            // `--name "Luke James Embrey"` reaches the process as TWO argv
            // tokens (the shell strips the quotes); the parser must treat
            // the value token as opaque — never re-split it on spaces.
            const signature = defineSignature("user:create").option("name");

            const spaced = parser.parse(signature, ["--name", "Luke James Embrey"]);
            const inline = parser.parse(signature, ["--name=Luke James Embrey"]);

            expect(spaced.issues).toHaveLength(0);
            expect(spaced.values.name).toBe("Luke James Embrey");
            expect(inline.issues).toHaveLength(0);
            expect(inline.values.name).toBe("Luke James Embrey");
        });

        test("an argument value with spaces is likewise preserved whole", () => {
            const signature = defineSignature("user:create").argument("full-name");

            const outcome = parser.parse(signature, ["Luke James Embrey"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values["full-name"]).toBe("Luke James Embrey");
        });

        test("the same value UNQUOTED at the shell arrives as three tokens — the extras reject as unexpected arguments", () => {
            // Documents why the quotes matter: quoting is the shell's job,
            // and without it the surplus words are surplus positionals.
            const signature = defineSignature("user:create").option("name");

            const outcome = parser.parse(signature, ["--name", "Luke", "James", "Embrey"]);

            expect(outcome.values.name).toBe("Luke");
            expect(outcome.issues.length).toBeGreaterThan(0);
            expect(outcome.issues.every((issue) => issue.message.includes("Unexpected argument"))).toBe(true);
        });

        test("an empty inline value (--outdir=) parses through as an empty string, not a parse error", () => {
            const outcome = parser.parse(buildLikeSignature, ["--outdir="]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.outdir).toBe("");
        });
    });

    describe("rejection paths", () => {
        test("rejects the smushed shortcut form (-Qredis) — and the issue names the smushed grammar, not an unknown option", () => {
            const signature = defineSignature("email:send").option("queue", { shortcut: "Q" });

            const outcome = parser.parse(signature, ["-Qredis"]);

            expect(outcome.issues).toHaveLength(1);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.SmushedShortOption);
            expect(outcome.issues[0]?.message).toContain("-Qredis");
        });

        test("a value-expecting option at the end of argv is a missing-value issue, not a silent undefined", () => {
            const outcome = parser.parse(buildLikeSignature, ["--outdir"]);

            expect(outcome.issues).toHaveLength(1);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.MissingOptionValue);
            expect(outcome.issues[0]?.fieldName).toBe("outdir");
        });

        test("a value-expecting option followed by another flag is a missing-value issue — the next flag is never swallowed as the value", () => {
            const outcome = parser.parse(buildLikeSignature, ["--outdir", "--minify"]);

            const missingValueIssue = outcome.issues.find(
                (issue) => issue.kind === SignatureParseIssueKind.MissingOptionValue
            );

            expect(missingValueIssue).toBeDefined();
            expect(missingValueIssue?.fieldName).toBe("outdir");
            expect(outcome.values.minify).toBe(true);
        });

        test("rejects an unknown option with an unknown-option issue naming the token", () => {
            const outcome = parser.parse(buildLikeSignature, ["--frobnicate"]);

            expect(outcome.issues).toHaveLength(1);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.UnknownOption);
            expect(outcome.issues[0]?.message).toContain("--frobnicate");
        });

        test("passing a value to a boolean flag (--minify=yes) is an unexpected-value issue", () => {
            const outcome = parser.parse(buildLikeSignature, ["--minify=yes"]);

            expect(outcome.issues).toHaveLength(1);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.UnexpectedOptionValue);
        });
    });

    describe("flags and defaults", () => {
        test("combining --minify and --compile parses cleanly with both flags true", () => {
            const outcome = parser.parse(buildLikeSignature, ["--minify", "--compile"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.minify).toBe(true);
            expect(outcome.values.compile).toBe(true);
        });

        test("absent flags parse to false and absent defaulted options parse to their default", () => {
            const outcome = parser.parse(buildLikeSignature, []);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.minify).toBe(false);
            expect(outcome.values.compile).toBe(false);
            expect(outcome.values.outdir).toBe("dist");
        });
    });

    describe("positional arguments", () => {
        test("fills declared arguments in order and reports a missing required argument", () => {
            const signature = defineSignature("email:send")
                .argument("user")
                .argument("channel", { default: "mail" });

            const filled = parser.parse(signature, ["42"]);
            const missing = parser.parse(signature, []);

            expect(filled.issues).toHaveLength(0);
            expect(filled.values.user).toBe("42");
            expect(filled.values.channel).toBe("mail");

            expect(missing.issues).toHaveLength(1);
            expect(missing.issues[0]?.kind).toBe(SignatureParseIssueKind.MissingRequiredArgument);
            expect(missing.issues[0]?.fieldName).toBe("user");
        });

        test("an array argument consumes every remaining positional and an extra positional on a non-array signature is unexpected", () => {
            const arraySignature = defineSignature("cache:forget").array("keys");
            const singleSignature = defineSignature("cache:forget").argument("key");

            const consumed = parser.parse(arraySignature, ["a", "b", "c"]);
            const overflow = parser.parse(singleSignature, ["a", "b"]);

            expect(consumed.issues).toHaveLength(0);
            expect(consumed.values.keys).toEqual(["a", "b", "c"]);

            expect(overflow.issues).toHaveLength(1);
            expect(overflow.issues[0]?.kind).toBe(SignatureParseIssueKind.UnexpectedArgument);
        });

        test("a bare -- terminator passes option-looking tokens through as positionals", () => {
            const signature = defineSignature("run").argument("script");

            const outcome = parser.parse(signature, ["--", "--not-an-option"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.script).toBe("--not-an-option");
        });
    });

    describe("required options", () => {
        test("a required valued option that is missing raises a missing-required-option issue naming the option", () => {
            const signature = defineSignature("deploy").option("target", { optional: false });

            const outcome = parser.parse(signature, []);

            expect(outcome.issues).toHaveLength(1);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.MissingRequiredOption);
            expect(outcome.issues[0]?.fieldName).toBe("target");
            expect(outcome.issues[0]?.message).toContain("'--target' is required");
        });

        test("a required valued option that is supplied parses cleanly", () => {
            const signature = defineSignature("deploy").option("target", { optional: false });

            const outcome = parser.parse(signature, ["--target", "production"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.target).toBe("production");
        });

        test("a required array option that never appears raises the at-least-once variant of the missing-required-option issue", () => {
            const signature = defineSignature("deploy").option("tag", { array: true });

            const outcome = parser.parse(signature, []);

            expect(outcome.issues).toHaveLength(1);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.MissingRequiredOption);
            expect(outcome.issues[0]?.fieldName).toBe("tag");
            expect(outcome.issues[0]?.message).toContain("required at least once");
            expect(outcome.values.tag).toEqual([]);
        });

        test("an optional array option omitted entirely parses to an empty array with no issue", () => {
            const signature = defineSignature("deploy").option("tag", { array: true, optional: true });

            const outcome = parser.parse(signature, []);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.tag).toEqual([]);
        });

        test("an optional valued option with no default parses to an explicit undefined entry when omitted", () => {
            const signature = defineSignature("email:send").option("queue");

            const outcome = parser.parse(signature, []);

            expect(outcome.issues).toHaveLength(0);
            expect(Object.hasOwn(outcome.values, "queue")).toBe(true);
            expect(outcome.values.queue).toBeUndefined();
        });
    });

    describe("array options", () => {
        test("repeated occurrences accumulate in argv order across all valued forms, long and shortcut alike", () => {
            const signature = defineSignature("deploy").option("tag", { array: true, shortcut: "t" });

            const outcome = parser.parse(signature, ["--tag", "a", "--tag=b", "-t", "c", "-t=d"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.tag).toEqual(["a", "b", "c", "d"]);
        });

        test("a single occurrence still parses to a one-element array, never a bare string", () => {
            const signature = defineSignature("deploy").option("tag", { array: true, shortcut: "t" });

            const outcome = parser.parse(signature, ["-t", "a"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.tag).toEqual(["a"]);
        });
    });

    describe("option lookup precision", () => {
        test("an unknown short option is an unknown-option issue naming the token and the command", () => {
            const outcome = parser.parse(buildLikeSignature, ["-Z"]);

            expect(outcome.issues).toHaveLength(1);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.UnknownOption);
            expect(outcome.issues[0]?.fieldName).toBe("Z");
            expect(outcome.issues[0]?.message).toContain("'-Z'");
            expect(outcome.issues[0]?.message).toContain("'build'");
        });

        test("a shortcut written in long form (--Q) never matches the shortcut — long lookups go by option name only", () => {
            const signature = defineSignature("email:send").option("queue", { shortcut: "Q" });

            const outcome = parser.parse(signature, ["--Q=redis"]);

            expect(outcome.issues).toHaveLength(1);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.UnknownOption);
            expect(outcome.issues[0]?.message).toContain("--Q=redis");
        });

        test("repeating a scalar valued option keeps the last occurrence", () => {
            const outcome = parser.parse(buildLikeSignature, ["--outdir", "first", "--outdir=second"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.outdir).toBe("second");
        });

        test("passing an inline value to a flag via its shortcut (-m=yes) is an unexpected-value issue", () => {
            const signature = defineSignature("build:assets").flag("minify", { shortcut: "m" });

            const outcome = parser.parse(signature, ["-m=yes"]);

            expect(outcome.issues).toHaveLength(1);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.UnexpectedOptionValue);
            expect(outcome.issues[0]?.fieldName).toBe("minify");
            expect(outcome.issues[0]?.message).toContain("does not take a value");
        });
    });

    describe("multiple missing or surplus fields report one issue each", () => {
        test("several missing required arguments each raise their own issue, in declaration order", () => {
            const signature = defineSignature("make:user").argument("first").argument("second");

            const outcome = parser.parse(signature, []);

            expect(outcome.issues).toHaveLength(2);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.MissingRequiredArgument);
            expect(outcome.issues[0]?.fieldName).toBe("first");
            expect(outcome.issues[1]?.kind).toBe(SignatureParseIssueKind.MissingRequiredArgument);
            expect(outcome.issues[1]?.fieldName).toBe("second");
        });

        test("a missing single argument and a missing array argument raise distinct message variants of the same issue kind", () => {
            const signature = defineSignature("cache:forget").argument("store").array("keys");

            const outcome = parser.parse(signature, []);

            expect(outcome.issues).toHaveLength(2);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.MissingRequiredArgument);
            expect(outcome.issues[0]?.message).toContain("Missing required argument 'store'");
            expect(outcome.issues[1]?.kind).toBe(SignatureParseIssueKind.MissingRequiredArgument);
            expect(outcome.issues[1]?.message).toContain("'keys' requires at least one value");
        });

        test("every surplus positional raises its own unexpected-argument issue naming the token", () => {
            const signature = defineSignature("cache:forget").argument("key");

            const outcome = parser.parse(signature, ["a", "b", "c"]);

            expect(outcome.issues).toHaveLength(2);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.UnexpectedArgument);
            expect(outcome.issues[0]?.message).toContain("'b'");
            expect(outcome.issues[1]?.kind).toBe(SignatureParseIssueKind.UnexpectedArgument);
            expect(outcome.issues[1]?.message).toContain("'c'");
        });
    });

    describe("adversarial argv values", () => {
        test("a bare -5 outside the -- escape reads as an unknown short option, never as a positional value", () => {
            const signature = defineSignature("adjust").argument("delta");

            const outcome = parser.parse(signature, ["-5"]);

            const unknownOption = outcome.issues.find((issue) => issue.kind === SignatureParseIssueKind.UnknownOption);
            const missingArgument = outcome.issues.find(
                (issue) => issue.kind === SignatureParseIssueKind.MissingRequiredArgument
            );

            expect(unknownOption?.message).toContain("'-5'");
            expect(missingArgument?.fieldName).toBe("delta");
        });

        test("the -- escape lets -5 through verbatim as a positional argument value", () => {
            const signature = defineSignature("adjust").argument("delta");

            const outcome = parser.parse(signature, ["--", "-5"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.delta).toBe("-5");
        });

        test("a negative-number option value needs the inline form: --offset=-5 parses, --offset -5 is a missing value", () => {
            const signature = defineSignature("scroll").option("offset");

            const inline = parser.parse(signature, ["--offset=-5"]);
            const spaced = parser.parse(signature, ["--offset", "-5"]);

            expect(inline.issues).toHaveLength(0);
            expect(inline.values.offset).toBe("-5");

            // "-5" tokenises as an option-shaped token, so the spaced form
            // hits the never-swallow-the-next-flag rule.
            expect(spaced.issues).toHaveLength(2);
            expect(spaced.issues[0]?.kind).toBe(SignatureParseIssueKind.MissingOptionValue);
            expect(spaced.issues[0]?.fieldName).toBe("offset");
            expect(spaced.issues[1]?.kind).toBe(SignatureParseIssueKind.UnknownOption);
        });

        test("the -- terminator also rescues a leading-dash option value in the spaced form (--offset -- -5)", () => {
            const signature = defineSignature("scroll").option("offset");

            const outcome = parser.parse(signature, ["--offset", "--", "-5"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.offset).toBe("-5");
        });

        test("an option value containing '=' splits only on the first one", () => {
            const signature = defineSignature("db:query").option("filter");

            const outcome = parser.parse(signature, ["--filter=key=value"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.filter).toBe("key=value");
        });

        test("an empty-string token in the spaced form is a valid empty value, not a missing one", () => {
            const signature = defineSignature("db:query").option("filter");

            const outcome = parser.parse(signature, ["--filter", ""]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.filter).toBe("");
        });

        test("emoji values survive verbatim as option values and positional arguments", () => {
            const signature = defineSignature("greet").argument("who").option("emote");

            const outcome = parser.parse(signature, ["\u{1F642}\u{1F44D}", "--emote=\u{1F389}"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.who).toBe("\u{1F642}\u{1F44D}");
            expect(outcome.values.emote).toBe("\u{1F389}");
        });

        test("a combining-mark value is passed through without Unicode normalisation", () => {
            const decomposed = "e\u0301";
            const signature = defineSignature("greet").argument("who");

            const outcome = parser.parse(signature, [decomposed]);

            expect(outcome.values.who).toBe(decomposed);
            expect((outcome.values.who as string).length).toBe(2);
            expect((outcome.values.who as string).charCodeAt(1)).toBe(0x0301);
        });

        test("a positional literally equal to '--' can be passed after the terminator", () => {
            const signature = defineSignature("cache:forget").array("keys");

            const outcome = parser.parse(signature, ["--", "--", "-"]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.keys).toEqual(["--", "-"]);
        });

        test("a very long option value round-trips without truncation", () => {
            const longValue = "x".repeat(10_000);
            const signature = defineSignature("db:query").option("filter");

            const outcome = parser.parse(signature, [`--filter=${longValue}`]);

            expect(outcome.issues).toHaveLength(0);
            expect(outcome.values.filter).toBe(longValue);
        });

        test("--__proto__=x is an unknown option and never plants a __proto__ key in the parsed values", () => {
            const outcome = parser.parse(buildLikeSignature, ["--__proto__=x"]);

            expect(outcome.issues).toHaveLength(1);
            expect(outcome.issues[0]?.kind).toBe(SignatureParseIssueKind.UnknownOption);
            expect(outcome.issues[0]?.fieldName).toBe("__proto__");
            expect(Object.hasOwn(outcome.values, "__proto__")).toBe(false);
        });
    });
});
