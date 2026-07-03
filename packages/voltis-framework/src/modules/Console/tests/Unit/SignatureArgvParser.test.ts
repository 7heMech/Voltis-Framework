import { describe, expect, test } from "bun:test";

import { SignatureArgvParser } from "@voltis/modules/Console/Parsing/SignatureArgvParser";
import { SignatureParseIssueKind } from "@voltis/modules/Console/Parsing/SignatureParseIssue";
import { defineSignature } from "@voltis/modules/Console/Signature/CommandSignature";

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
});
