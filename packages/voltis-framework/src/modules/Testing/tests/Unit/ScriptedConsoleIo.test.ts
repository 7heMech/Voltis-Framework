import { describe, expect, test } from "bun:test";

import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";
import { ScriptedConsoleIo } from "#voltis/modules/Testing/Internal/Console/ScriptedConsoleIo";

/**
 * `ScriptedConsoleIo` stands in for a terminal in a command test that
 * prompts: it must say it can prompt, answer each question from its
 * script in order, fail loud when the script runs out rather than answer
 * something no case chose, and write output where the case can read it.
 */
describe("ScriptedConsoleIo", () =>
{
    test("it reports itself interactive, answers each confirm() in turn, and records the questions", async () =>
    {
        const io = new ScriptedConsoleIo(CapturedConsoleStreams.create(), [true, false]);

        expect(io.interactive).toBe(true);
        expect(await io.confirm("First?")).toBe(true);
        expect(await io.confirm("Second?")).toBe(false);
        expect(io.confirmQuestions).toEqual(["First?", "Second?"]);
    });

    test("a question past the end of its script fails loud, naming the question", async () =>
    {
        const io = new ScriptedConsoleIo(CapturedConsoleStreams.create(), []);
        const failure = await FailureCapture.rejection(async () => await io.confirm("Delete everything?"));

        expect((failure as Error).message).toContain("Delete everything?");
    });

    test("what it writes reaches the captured streams", () =>
    {
        const captured = CapturedConsoleStreams.create();
        const io = new ScriptedConsoleIo(captured, []);

        io.line("on stdout");

        expect(captured.stdout()).toContain("on stdout");
    });
});
