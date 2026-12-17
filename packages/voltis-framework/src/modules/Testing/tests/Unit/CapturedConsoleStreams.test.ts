import { describe, expect, test } from "bun:test";

import { CapturedConsoleStreams } from "#voltis/modules/Testing/Internal/Console/CapturedConsoleStreams";

/**
 * The console suites hand `ConsoleIo` these streams and read back what
 * a command wrote. A capture that mixed the two streams, lost a write,
 * or reported itself as a terminal, or a width, when the case did not
 * ask for one, would change what `ConsoleIo` renders and let a case pass
 * for the wrong output.
 */
describe("CapturedConsoleStreams", () =>
{
    test("each stream keeps every write, in order, apart from the other", () =>
    {
        const captured = CapturedConsoleStreams.create();

        captured.streams.stdout.write("first ");
        captured.streams.stderr.write("warning");
        captured.streams.stdout.write("second");

        expect(captured.stdout()).toBe("first second");
        expect(captured.stderr()).toBe("warning");
    });

    test("by default neither stream is a terminal, and stdout reports no width", () =>
    {
        const captured = CapturedConsoleStreams.create();

        expect(captured.streams.stdout.isTTY).toBe(false);
        expect(captured.streams.stderr.isTTY).toBe(false);
        expect(captured.streams.stdout.columns).toBeUndefined();
    });

    test("each stream reports itself as a terminal when asked, and stdout reports the width given", () =>
    {
        const captured = CapturedConsoleStreams.create({ stdoutIsTty: true, stderrIsTty: true, stdoutColumns: 72 });

        expect(captured.streams.stdout.isTTY).toBe(true);
        expect(captured.streams.stderr.isTTY).toBe(true);
        expect(captured.streams.stdout.columns).toBe(72);
        expect(captured.streams.stderr.columns).toBeUndefined();
    });
});
