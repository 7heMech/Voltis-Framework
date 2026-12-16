import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { EnvFileEditor } from "#voltis/modules/Console/Env/EnvFileEditor";
import { DuplicateEnvKeyError } from "#voltis/modules/Console/Errors/DuplicateEnvKeyError";
import { EnvFileMissingError } from "#voltis/modules/Console/Errors/EnvFileMissingError";
import { InvalidEnvKeyError } from "#voltis/modules/Console/Errors/InvalidEnvKeyError";

/**
 * The line-preserving `.env` editor behind the key commands. The three
 * guarantees under test: untouched lines round-trip byte-identical,
 * saves are atomic (temp file + rename, mode preserved), and duplicate
 * keys fail loud instead of silently editing the wrong occurrence.
 */
let temporaryDirectoryPath: string;

beforeEach(async () => {
    temporaryDirectoryPath = await mkdtemp(joinPath(tmpdir(), "voltis-env-editor-"));
});

afterEach(async () => {
    await rm(temporaryDirectoryPath, { recursive: true, force: true });
});

function envFilePath(): string
{
    return joinPath(temporaryDirectoryPath, ".env");
}

async function writeEnvFile(contents: string): Promise<string>
{
    const filePath = envFilePath();
    await writeFile(filePath, contents, "utf-8");

    return filePath;
}

async function readEnvFile(): Promise<string>
{
    return readFile(envFilePath(), "utf-8");
}

async function expectRejection<ErrorType extends Error>(
    run: () => Promise<unknown>,
    errorClass: abstract new (...constructorArguments: never[]) => ErrorType
): Promise<ErrorType>
{
    try
    {
        await run();
    }
    catch (error)
    {
        expect(error).toBeInstanceOf(errorClass);

        return error as ErrorType;
    }

    throw new Error("Expected the call to throw, but it completed without throwing.");
}

describe("EnvFileEditor", () => {
    describe("open — failure modes", () => {
        test("a missing file throws EnvFileMissingError carrying the path and the cp .env.example recovery hint", async () => {
            const missingPath = joinPath(temporaryDirectoryPath, ".env");

            const error = await expectRejection(() => EnvFileEditor.open(missingPath), EnvFileMissingError);

            expect(error.code).toBe("env-file-missing");
            expect(error.filePath).toBe(missingPath);
            expect(error.message).toContain(missingPath);
            expect(error.message).toContain("cp .env.example .env");
        });
    });

    describe("byte-identical preservation", () => {
        test("open then save without any set writes the file back byte-identical", async () => {
            const original =
                "# Application settings\n" +
                "APP_NAME=demo\n" +
                "\n" +
                "export APP_DEBUG=true\n" +
                "APP_URL = https://example.test\n" +
                "  INDENTED=1\n" +
                "# trailing comment\n";
            await writeEnvFile(original);

            const editor = await EnvFileEditor.open(envFilePath());
            await editor.save();

            expect(await readEnvFile()).toBe(original);
        });

        test("updating one key rewrites only that line — comments, blanks, spacing quirks, and export prefixes stay byte-identical", async () => {
            await writeEnvFile(
                "# Application settings\n" +
                "APP_NAME=demo\n" +
                "\n" +
                "export APP_DEBUG=true\n" +
                "APP_URL = https://example.test\n" +
                "  INDENTED=1\n" +
                "APP_KEY=placeholder\n" +
                "# trailing comment\n"
            );

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("APP_KEY", "base64:notARealKey123");
            await editor.save();

            expect(await readEnvFile()).toBe(
                "# Application settings\n" +
                "APP_NAME=demo\n" +
                "\n" +
                "export APP_DEBUG=true\n" +
                "APP_URL = https://example.test\n" +
                "  INDENTED=1\n" +
                "APP_KEY=base64:notARealKey123\n" +
                "# trailing comment\n"
            );
        });

        test("updating an export-prefixed key keeps the export prefix on its line", async () => {
            await writeEnvFile("export APP_DEBUG=true\nAPP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("APP_DEBUG", "false");
            await editor.save();

            expect(await readEnvFile()).toBe("export APP_DEBUG=false\nAPP_NAME=demo\n");
        });

        test("updating a spaced `KEY = value` assignment keeps the spacing around the equals sign", async () => {
            await writeEnvFile("APP_URL = https://example.test\n");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("APP_URL", "https://new.test");
            await editor.save();

            expect(await readEnvFile()).toBe("APP_URL = https://new.test\n");
        });

        test("setting an absent key appends it at the end of the file, before the trailing newline", async () => {
            await writeEnvFile("APP_NAME=demo\n# last comment\n");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("NEW_FLAG", "1");
            await editor.save();

            expect(await readEnvFile()).toBe("APP_NAME=demo\n# last comment\nNEW_FLAG=1\n");
        });
    });

    describe("get and has — parsing and unquoting", () => {
        test("unquoted, single-quoted, and double-quoted values all read back as the bare value", async () => {
            await writeEnvFile(
                "BARE=plain\n" +
                "SINGLE='hello world'\n" +
                "DOUBLE=\"hello world\"\n"
            );

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.get("BARE")).toBe("plain");
            expect(editor.get("SINGLE")).toBe("hello world");
            expect(editor.get("DOUBLE")).toBe("hello world");
        });

        test("a double-quoted value decodes JSON escapes — a two-character backslash-n in the file reads back as a real newline", async () => {
            await writeEnvFile("MULTI=\"line1\\nline2\"\n");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.get("MULTI")).toBe("line1\nline2");
        });

        test("a '#' inside quotes is part of the value, not a comment", async () => {
            await writeEnvFile("SECRET=\"abc#def\"\nSINGLE='left#right'\n");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.get("SECRET")).toBe("abc#def");
            expect(editor.get("SINGLE")).toBe("left#right");
        });

        test("an unquoted value keeps everything after the first equals sign — a trailing ' # comment' is returned as part of the value, not stripped", async () => {
            // Pinned behaviour: unlike most dotenv loaders, the editor does
            // not strip unquoted inline comments — the whole tail is the value.
            await writeEnvFile("VALUE=abc # comment\n");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.get("VALUE")).toBe("abc # comment");
        });

        test("a value containing '=' splits only on the first equals sign", async () => {
            await writeEnvFile("DSN=postgres://u:p@host/db?a=b=c\n");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.get("DSN")).toBe("postgres://u:p@host/db?a=b=c");
        });

        test("a double-quoted value that is not valid JSON falls back to stripping just the outer quotes", async () => {
            await writeEnvFile("WEIRD=\"abc\"def\"\n");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.get("WEIRD")).toBe("abc\"def");
        });

        test("a lone double-quote character is returned as-is — one character is too short to be a quoted pair", async () => {
            await writeEnvFile("LONE=\"\n");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.get("LONE")).toBe("\"");
        });

        test("has() is true for assignments (including indented ones) and false for absent, commented-out, and equals-less lines", async () => {
            await writeEnvFile(
                "PRESENT=1\n" +
                "  PADDED=2\n" +
                "# COMMENTED=3\n" +
                "NOT_AN_ASSIGNMENT\n"
            );

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.has("PRESENT")).toBe(true);
            expect(editor.has("PADDED")).toBe(true);
            expect(editor.get("PADDED")).toBe("2");
            expect(editor.has("COMMENTED")).toBe(false);
            expect(editor.has("NOT_AN_ASSIGNMENT")).toBe(false);
            expect(editor.has("ABSENT")).toBe(false);
        });

        test("get() returns null for an absent key", async () => {
            await writeEnvFile("APP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.get("ABSENT")).toBeNull();
        });

        test("get() resolves duplicated keys last-wins, matching dotenv loader semantics", async () => {
            await writeEnvFile("APP_KEY=first\nAPP_NAME=demo\nAPP_KEY=second\n");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.get("APP_KEY")).toBe("second");
        });
    });

    describe("set — duplicate keys fail loud", () => {
        test("setting a key that appears more than once throws DuplicateEnvKeyError naming the key, and never edits either occurrence", async () => {
            const original = "APP_KEY=first\nAPP_NAME=demo\nAPP_KEY=second\n";
            await writeEnvFile(original);

            const editor = await EnvFileEditor.open(envFilePath());

            const error = await expectRejection(
                async () => editor.set("APP_KEY", "base64:replacement"),
                DuplicateEnvKeyError
            );

            expect(error.code).toBe("duplicate-env-key");
            expect(error.key).toBe("APP_KEY");
            expect(error.message).toContain("'APP_KEY'");
            expect(error.message).toContain("appears more than once");

            // The throw happens before any line mutates — a save now
            // still round-trips the original file byte-identical.
            await editor.save();
            expect(await readEnvFile()).toBe(original);
        });
    });

    describe("set — key validation fails loud", () => {
        test.each([
            ["MY KEY", "a space"],
            ["9KEY", "a leading digit"],
            ["KEY-NAME", "a dash"],
            ["KEY=EXTRA", "an equals sign that would mutate the key/value split"],
            ["", "an empty string"],
            ["café", "a non-ASCII letter"],
            [" APP_KEY", "leading whitespace"],
        ])(
            "the key %j is rejected with InvalidEnvKeyError (%s) — no line is written that would re-parse differently",
            async (invalidKey) => {
                const original = "APP_NAME=demo\n";
                await writeEnvFile(original);

                const editor = await EnvFileEditor.open(envFilePath());

                const error = await expectRejection(
                    async () => editor.set(invalidKey, "value"),
                    InvalidEnvKeyError
                );

                expect(error.code).toBe("invalid-env-key");
                expect(error.key).toBe(invalidKey);
                expect(error.message).toContain("letters, digits and underscores");

                // The throw happens before any mutation — a save still
                // round-trips the original file byte-identical.
                await editor.save();
                expect(await readEnvFile()).toBe(original);
            }
        );

        test("a key containing a newline is rejected — the injection is refused and the diagnostic shows the escaped key, not a corrupted two-line message", async () => {
            // Without validation, set("A\nB", "x") would write a raw line
            // break into the file, injecting a bogus 'B=x' assignment.
            await writeEnvFile("APP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());

            const error = await expectRejection(
                async () => editor.set("A\nB", "x"),
                InvalidEnvKeyError
            );

            expect(error.key).toBe("A\nB");
            // JSON.stringify in the message keeps the control character
            // visible as a two-character escape.
            expect(error.message).toContain("\"A\\nB\"");
            expect(error.message.includes("A\nB")).toBe(false);
        });

        test("underscore-led and digit-bearing keys are valid — the guard accepts the full assignment grammar", async () => {
            await writeEnvFile("APP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("_PRIVATE", "1");
            editor.set("KEY_2", "two");
            await editor.save();

            expect(await readEnvFile()).toBe("APP_NAME=demo\n_PRIVATE=1\nKEY_2=two\n");

            // Round-trip proof: what set() accepted, open() can read back.
            const reopened = await EnvFileEditor.open(envFilePath());
            expect(reopened.get("_PRIVATE")).toBe("1");
            expect(reopened.get("KEY_2")).toBe("two");
        });
    });

    describe("set — value serialisation", () => {
        test("a value with whitespace, quotes, or '#' is written JSON-quoted; plain values (including base64 with + / =) stay bare", async () => {
            await writeEnvFile("APP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("MESSAGE", "hello world");
            editor.set("HASHED", "abc#def");
            editor.set("QUOTED", "it's");
            editor.set("APP_KEY", "base64:AB+/CD==");
            await editor.save();

            expect(await readEnvFile()).toBe(
                "APP_NAME=demo\n" +
                "MESSAGE=\"hello world\"\n" +
                "HASHED=\"abc#def\"\n" +
                "QUOTED=\"it's\"\n" +
                "APP_KEY=base64:AB+/CD==\n"
            );
        });

        test("a value containing a real newline serialises to an escaped single line — the file structure never corrupts", async () => {
            await writeEnvFile("APP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("MULTI", "first\nsecond");
            await editor.save();

            const savedContents = await readEnvFile();

            // Still exactly three physical lines: APP_NAME, MULTI, trailing newline.
            expect(savedContents.split("\n")).toEqual([
                "APP_NAME=demo",
                "MULTI=\"first\\nsecond\"",
                "",
            ]);

            const reopened = await EnvFileEditor.open(envFilePath());
            expect(reopened.get("MULTI")).toBe("first\nsecond");
        });

        test("a value with a tab character round-trips through quoting and unquoting unchanged", async () => {
            await writeEnvFile("APP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("TABBED", "left\x09right");
            await editor.save();

            const reopened = await EnvFileEditor.open(envFilePath());
            const value = reopened.get("TABBED");

            expect(value).toBe("left\x09right");
            expect(value?.charCodeAt(4)).toBe(9);
        });

        test("setting a key to the empty string writes a bare `KEY=` line, and reads back as the empty string", async () => {
            await writeEnvFile("APP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("EMPTY", "");
            await editor.save();

            expect(await readEnvFile()).toBe("APP_NAME=demo\nEMPTY=\n");

            const reopened = await EnvFileEditor.open(envFilePath());
            expect(reopened.has("EMPTY")).toBe(true);
            expect(reopened.get("EMPTY")).toBe("");
        });
    });

    describe("save — atomicity and file mode", () => {
        test("after save no temporary sibling file remains in the directory", async () => {
            await writeEnvFile("APP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("APP_KEY", "base64:notARealKey123");
            await editor.save();

            const directoryEntries = await readdir(temporaryDirectoryPath);
            expect(directoryEntries).toEqual([".env"]);

            // The rename source is a pid-suffixed sibling — pin that the
            // exact temp path the editor writes through is gone too.
            const temporaryPath = `${envFilePath()}.tmp.${process.pid}`;
            expect(await Bun.file(temporaryPath).exists()).toBe(false);
        });

        test("save preserves the original file mode — a 0o600 secrets file stays 0o600", async () => {
            await writeEnvFile("APP_NAME=demo\n");
            await chmod(envFilePath(), 0o600);

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("APP_KEY", "base64:notARealKey123");
            await editor.save();

            const savedStat = await stat(envFilePath());
            expect(savedStat.mode & 0o777).toBe(0o600);
        });
    });

    describe("edge cases", () => {
        test("an empty file accepts a new key and saves as a single assignment with a trailing newline", async () => {
            await writeEnvFile("");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.has("APP_KEY")).toBe(false);
            expect(editor.get("APP_KEY")).toBeNull();

            editor.set("APP_KEY", "base64:notARealKey123");
            await editor.save();

            expect(await readEnvFile()).toBe("APP_KEY=base64:notARealKey123\n");
        });

        test("updating a key in a file without a trailing newline does not add one", async () => {
            await writeEnvFile("APP_KEY=old");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("APP_KEY", "new");
            await editor.save();

            expect(await readEnvFile()).toBe("APP_KEY=new");
        });

        test("appending a key to a file without a trailing newline adds the assignment on its own line and ends the file with a newline", async () => {
            await writeEnvFile("APP_NAME=demo");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("NEW_KEY", "1");
            await editor.save();

            expect(await readEnvFile()).toBe("APP_NAME=demo\nNEW_KEY=1\n");
        });

        test("a CRLF-authored file is normalised on open — keys are visible to has()/get() and set() edits in place instead of appending a duplicate", async () => {
            // Regression: before open() normalised CRLF endings, a
            // `KEY=value\r\n` line was invisible to has()/get() (the
            // assignment pattern's `.` cannot match `\r`), so guards
            // like the APP_KEY overwrite confirmation were silently
            // bypassed and set() stacked a duplicate LF line under the
            // stale CRLF one.
            await writeEnvFile("APP_NAME=demo\r\nAPP_KEY=old\r\n");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.has("APP_KEY")).toBe(true);
            expect(editor.get("APP_KEY")).toBe("old");

            editor.set("APP_KEY", "new");
            await editor.save();

            expect(await readEnvFile()).toBe("APP_NAME=demo\nAPP_KEY=new\n");
        });

        test("saving a CRLF-authored file rewrites it fully LF-normalised, comments and blank lines included", async () => {
            await writeEnvFile("# comment\r\n\r\nexport APP_NAME=demo\r\nAPP_KEY=old\r\n");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("APP_KEY", "new");
            await editor.save();

            expect(await readEnvFile()).toBe("# comment\n\nexport APP_NAME=demo\nAPP_KEY=new\n");
        });

        test("mixed CRLF and LF endings in one file normalise to a single consistent form", async () => {
            await writeEnvFile("APP_NAME=demo\r\nAPP_KEY=old\nAPP_DEBUG=true\r\n");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.has("APP_NAME")).toBe(true);
            expect(editor.has("APP_KEY")).toBe(true);
            expect(editor.has("APP_DEBUG")).toBe(true);

            editor.set("APP_DEBUG", "false");
            await editor.save();

            expect(await readEnvFile()).toBe("APP_NAME=demo\nAPP_KEY=old\nAPP_DEBUG=false\n");
        });

        test("a leading UTF-8 BOM is stripped on open so the first assignment is readable, and never written back", async () => {
            await writeEnvFile("\uFEFFAPP_KEY=first\nAPP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.has("APP_KEY")).toBe(true);
            expect(editor.get("APP_KEY")).toBe("first");

            editor.set("APP_NAME", "renamed");
            await editor.save();

            const savedContents = await readEnvFile();
            expect(savedContents.charCodeAt(0)).not.toBe(0xFEFF);
            expect(savedContents).toBe("APP_KEY=first\nAPP_NAME=renamed\n");
        });

        test("a lone carriage return inside a line is not a line ending — the normalisation touches CRLF pairs only and the line stays unparseable", async () => {
            // Boundary of the deliberate normalisation: a bare \r mid-line
            // is not Windows line-ending debris, and rewriting it could
            // split an (already malformed) value into two lines. The line
            // round-trips byte-identical as a non-assignment line.
            await writeEnvFile("BROKEN=va\rlue\nAPP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());

            expect(editor.has("BROKEN")).toBe(false);
            expect(editor.has("APP_NAME")).toBe(true);

            editor.set("APP_NAME", "renamed");
            await editor.save();

            expect(await readEnvFile()).toBe("BROKEN=va\rlue\nAPP_NAME=renamed\n");
        });

        test("unicode values round-trip byte-identical — no normalisation is applied to combining marks or emoji", async () => {
            const combiningMarkValue = "cafe\u0301";     // e + combining acute (U+0301) — NOT precomposed
            const precomposedValue = "caf\u00E9";          // the NFC form of the same text
            const emojiValue = "caf\u00E9-\uD83D\uDE42";     // precomposed e-acute + surrogate-pair emoji

            await writeEnvFile("APP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("COMBINING", combiningMarkValue);
            editor.set("EMOJI", emojiValue);
            await editor.save();

            const reopened = await EnvFileEditor.open(envFilePath());

            expect(reopened.get("COMBINING")).toBe(combiningMarkValue);
            expect(reopened.get("COMBINING")).not.toBe(precomposedValue);
            expect(reopened.get("COMBINING")?.charCodeAt(4)).toBe(0x0301);
            expect(reopened.get("EMOJI")).toBe(emojiValue);
            // 7 UTF-16 code units: c, a, f, e-acute, hyphen, plus the two-unit surrogate pair.
            expect(reopened.get("EMOJI")?.length).toBe(7);
        });

        test("a very long value round-trips unchanged", async () => {
            const longValue = "A".repeat(8192);
            await writeEnvFile("APP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());
            editor.set("LONG", longValue);
            await editor.save();

            const reopened = await EnvFileEditor.open(envFilePath());
            expect(reopened.get("LONG")).toBe(longValue);
        });

        test("keys named __proto__ and constructor behave as plain keys and never pollute Object.prototype", async () => {
            await writeEnvFile("APP_NAME=demo\n");

            const editor = await EnvFileEditor.open(envFilePath());

            // The line store is an array of objects, not a record keyed by
            // user input — prototype members must not leak into lookups.
            expect(editor.has("constructor")).toBe(false);
            expect(editor.get("constructor")).toBeNull();
            expect(editor.has("__proto__")).toBe(false);

            editor.set("__proto__", "polluted");
            await editor.save();

            const reopened = await EnvFileEditor.open(envFilePath());
            expect(reopened.get("__proto__")).toBe("polluted");
            expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
        });
    });
});
