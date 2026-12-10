import { describe, expect, spyOn, test } from "bun:test";

import { LastResortErrorWriter } from "@voltis/modules/Logging/LastResortErrorWriter";

/**
 * The one line the framework writes to stderr when a failure cannot be
 * logged. It is read where nothing escapes it for the reader: a terminal,
 * a systemd journal, a container's log, or a detached server's
 * `server-console.log`. So whatever a failure's message holds, the line
 * stays one line and never drives the terminal that shows it, as a log
 * line written by the built-in formatters does.
 */

/** Runs `action`, and hands back each line written to stderr meanwhile, writing none of them. */
function stderrWrittenWhile(action: () => void): readonly string[]
{
    const stderrWrite = spyOn(process.stderr, "write").mockImplementation(() => true);

    try
    {
        action();

        return stderrWrite.mock.calls.map((writeArguments) => String(writeArguments[0]));
    }
    finally
    {
        stderrWrite.mockRestore();
    }
}

describe("LastResortErrorWriter", () =>
{
    test("write() names what failed after the summary, as its name and message, on one line", () =>
    {
        const lines = stderrWrittenWhile(() => LastResortErrorWriter.write("The logger failed to close", new TypeError("stream ended")));

        expect(lines).toEqual(["The logger failed to close: TypeError: stream ended\n"]);
    });

    test.each([
        ["undefined", undefined, "undefined"],
        ["null", null, "null"],
        ["a string", "a thrown string", "a thrown string"],
        ["an object with no prototype, which String() cannot read", Object.create(null) as object, "[object Object] (its own text could not be read)"],
    ])("write() describes a thrown value that is not an Error (%s) without throwing", (_description, thrown: unknown, expectedText: string) =>
    {
        const lines = stderrWrittenWhile(() => LastResortErrorWriter.write("It failed", thrown));

        expect(lines).toEqual([`It failed: ${expectedText}\n`]);
    });

    test("writeLine() writes the text as it is when it holds nothing to escape", () =>
    {
        expect(stderrWrittenWhile(() => LastResortErrorWriter.writeLine("A plain line."))).toEqual(["A plain line.\n"]);
    });

    test("a line feed, a carriage return and the line and paragraph separators are escaped, so the text cannot add a line of its own", () =>
    {
        const lines = stderrWrittenWhile(() =>
        {
            LastResortErrorWriter.writeLine("one\ntwo\rthree\u2028four\u2029five");
        });

        expect(lines).toHaveLength(1);
        expect((lines[0] as string).match(/[\n\r\u2028\u2029]/g)).toEqual(["\n"]);
        expect(lines[0]).toContain("one\\ntwo\\rthree");
    });

    test("an escape sequence, DEL and a bidi override are escaped, so the line cannot drive or reorder the terminal showing it", () =>
    {
        const lines = stderrWrittenWhile(() =>
        {
            LastResortErrorWriter.writeLine("clear\u001b[2Jthen\u007fdelete then \u202Eevil");
        });

        expect(lines).toHaveLength(1);
        expect(lines[0]).not.toContain("\u001b");
        expect(lines[0]).not.toContain("\u007f");
        expect(lines[0]).not.toContain("\u202E");
    });

    test("an emoji and text in other scripts are written as they are", () =>
    {
        expect(stderrWrittenWhile(() => LastResortErrorWriter.writeLine("Échec 🙂 失败"))).toEqual(["Échec 🙂 失败\n"]);
    });
});
