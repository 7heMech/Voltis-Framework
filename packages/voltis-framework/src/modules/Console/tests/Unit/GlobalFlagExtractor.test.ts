import { describe, expect, test } from "bun:test";

import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { GlobalFlagExtractor } from "@voltis/modules/Console/Parsing/GlobalFlagExtractor";

/**
 * Coverage for the pre-parse global-flag pass: framework-owned flags
 * are stripped from anywhere before the `--` terminator (they are
 * position-blind, exact-token matches), everything else — including
 * unknown flags and lookalikes — is left in place for the signature
 * parser.
 */
describe("GlobalFlagExtractor", () => {
    const extractor = new GlobalFlagExtractor();

    describe("defaults when no global flags are present", () => {
        test("an empty argv yields flag-level defaults: normal verbosity, no ansi override, everything off", () => {
            const extraction = extractor.extract([]);

            expect(extraction.flags.help).toBe(false);
            expect(extraction.flags.version).toBe(false);
            expect(extraction.flags.noInteraction).toBe(false);
            expect(extraction.flags.verbosity).toBe(Verbosity.Normal);
            expect(extraction.flags.ansiMode).toBeNull();
            expect(extraction.remainingArgv).toEqual([]);
        });

        test("argv without global flags passes through untouched, in order", () => {
            const extraction = extractor.extract(["email:send", "42", "--queue", "redis"]);

            expect(extraction.remainingArgv).toEqual(["email:send", "42", "--queue", "redis"]);
            expect(extraction.flags.verbosity).toBe(Verbosity.Normal);
        });
    });

    describe("every global flag and its alias is extracted", () => {
        test("--help and -h both set help and are removed from the remaining argv", () => {
            for (const helpToken of ["--help", "-h"])
            {
                const extraction = extractor.extract(["build", helpToken]);

                expect(extraction.flags.help).toBe(true);
                expect(extraction.remainingArgv).toEqual(["build"]);
            }
        });

        test("--version and -V both set version", () => {
            for (const versionToken of ["--version", "-V"])
            {
                const extraction = extractor.extract([versionToken]);

                expect(extraction.flags.version).toBe(true);
                expect(extraction.remainingArgv).toEqual([]);
            }
        });

        test("uppercase -V is version while lowercase -v is verbosity — the aliases are case-distinct", () => {
            const extraction = extractor.extract(["-V"]);

            expect(extraction.flags.version).toBe(true);
            expect(extraction.flags.verbosity).toBe(Verbosity.Normal);
        });

        test("--quiet and -q both drop verbosity to quiet", () => {
            for (const quietToken of ["--quiet", "-q"])
            {
                const extraction = extractor.extract([quietToken]);

                expect(extraction.flags.verbosity).toBe(Verbosity.Quiet);
                expect(extraction.remainingArgv).toEqual([]);
            }
        });

        test("--no-interaction and -n both set noInteraction", () => {
            for (const noInteractionToken of ["--no-interaction", "-n"])
            {
                const extraction = extractor.extract([noInteractionToken]);

                expect(extraction.flags.noInteraction).toBe(true);
                expect(extraction.remainingArgv).toEqual([]);
            }
        });

        test("--verbose and -v raise verbosity one level; -vv and -vvv raise it further", () => {
            expect(extractor.extract(["--verbose"]).flags.verbosity).toBe(Verbosity.Verbose);
            expect(extractor.extract(["-v"]).flags.verbosity).toBe(Verbosity.Verbose);
            expect(extractor.extract(["-vv"]).flags.verbosity).toBe(Verbosity.VeryVerbose);
            expect(extractor.extract(["-vvv"]).flags.verbosity).toBe(Verbosity.Debug);
        });

        test("--ansi forces colour on and --no-ansi forces it off; neither leaves the mode null for config to decide", () => {
            expect(extractor.extract(["--ansi"]).flags.ansiMode).toBe(AnsiMode.Always);
            expect(extractor.extract(["--no-ansi"]).flags.ansiMode).toBe(AnsiMode.Never);
            expect(extractor.extract(["build"]).flags.ansiMode).toBeNull();
        });
    });

    describe("verbosity combination semantics", () => {
        test("the highest verbosity token wins regardless of argv order", () => {
            expect(extractor.extract(["-v", "-vvv"]).flags.verbosity).toBe(Verbosity.Debug);
            expect(extractor.extract(["-vvv", "-v"]).flags.verbosity).toBe(Verbosity.Debug);
        });

        test("repeating -v does not stack additively — three separate -v tokens stay at plain verbose", () => {
            const extraction = extractor.extract(["-v", "-v", "-v"]);

            expect(extraction.flags.verbosity).toBe(Verbosity.Verbose);
        });

        test("quiet wins over any verbosity stacking, in either order", () => {
            expect(extractor.extract(["-q", "-vvv"]).flags.verbosity).toBe(Verbosity.Quiet);
            expect(extractor.extract(["-vvv", "-q"]).flags.verbosity).toBe(Verbosity.Quiet);
        });

        test("-vvvv is not a recognised verbosity token — it stays in the remaining argv at normal verbosity", () => {
            const extraction = extractor.extract(["-vvvv"]);

            expect(extraction.flags.verbosity).toBe(Verbosity.Normal);
            expect(extraction.remainingArgv).toEqual(["-vvvv"]);
        });
    });

    describe("ansi flags apply last-one-wins", () => {
        test("--ansi followed by --no-ansi ends up never; the reverse ends up always", () => {
            expect(extractor.extract(["--ansi", "--no-ansi"]).flags.ansiMode).toBe(AnsiMode.Never);
            expect(extractor.extract(["--no-ansi", "--ansi"]).flags.ansiMode).toBe(AnsiMode.Always);
        });
    });

    describe("the -- terminator stops extraction", () => {
        test("global flags after -- are literals: none are extracted and the terminator itself is kept for the parser", () => {
            const extraction = extractor.extract(["run", "--", "--help", "-q", "-vvv", "--ansi", "-V"]);

            expect(extraction.flags.help).toBe(false);
            expect(extraction.flags.version).toBe(false);
            expect(extraction.flags.verbosity).toBe(Verbosity.Normal);
            expect(extraction.flags.ansiMode).toBeNull();
            expect(extraction.remainingArgv).toEqual(["run", "--", "--help", "-q", "-vvv", "--ansi", "-V"]);
        });

        test("global flags before -- are still extracted while the tail stays literal", () => {
            const extraction = extractor.extract(["-q", "run", "--", "-q"]);

            expect(extraction.flags.verbosity).toBe(Verbosity.Quiet);
            expect(extraction.remainingArgv).toEqual(["run", "--", "-q"]);
        });
    });

    describe("what stays in the remaining argv", () => {
        test("globals are removed from anywhere while the command and its own tokens keep their relative order", () => {
            const extraction = extractor.extract(["-h", "email:send", "-q", "42", "--queue", "redis", "--no-interaction"]);

            expect(extraction.flags.help).toBe(true);
            expect(extraction.flags.verbosity).toBe(Verbosity.Quiet);
            expect(extraction.flags.noInteraction).toBe(true);
            expect(extraction.remainingArgv).toEqual(["email:send", "42", "--queue", "redis"]);
        });

        test("unknown flags are left in place for the signature parser to reject", () => {
            const extraction = extractor.extract(["--frobnicate", "-x"]);

            expect(extraction.remainingArgv).toEqual(["--frobnicate", "-x"]);
            expect(extraction.flags.help).toBe(false);
        });

        test("lookalike tokens are not extracted — matching is exact, never prefix or inline-value based", () => {
            const lookalikes = ["--helpme", "-hh", "--quiet=true", "--Help", "--ansi=always", "--no-interactions"];

            const extraction = extractor.extract(lookalikes);

            expect(extraction.remainingArgv).toEqual(lookalikes);
            expect(extraction.flags.help).toBe(false);
            expect(extraction.flags.verbosity).toBe(Verbosity.Normal);
            expect(extraction.flags.ansiMode).toBeNull();
            expect(extraction.flags.noInteraction).toBe(false);
        });

        test("extraction is position-blind: a global-flag-shaped token in an option-value slot is still stripped — the escape is --", () => {
            // `--queue -q` loses the `-q` to the extractor (the signature
            // parser then reports the missing value); `--queue -- -q` keeps
            // it literal.
            const stripped = extractor.extract(["email:send", "--queue", "-q"]);
            const escaped = extractor.extract(["email:send", "--queue", "--", "-q"]);

            expect(stripped.flags.verbosity).toBe(Verbosity.Quiet);
            expect(stripped.remainingArgv).toEqual(["email:send", "--queue"]);

            expect(escaped.flags.verbosity).toBe(Verbosity.Normal);
            expect(escaped.remainingArgv).toEqual(["email:send", "--queue", "--", "-q"]);
        });

        test("empty-string tokens pass through untouched", () => {
            const extraction = extractor.extract(["", "-q", ""]);

            expect(extraction.flags.verbosity).toBe(Verbosity.Quiet);
            expect(extraction.remainingArgv).toEqual(["", ""]);
        });
    });
});
