import { describe, expect, test } from "bun:test";

import { ExitSignalName } from "@voltis/modules/Server/Instance/ExitSignalName";

/**
 * How a child process's ending signal is written. Bun reports a signal
 * with no name, such as a Linux real-time signal, as a number, and the
 * framework writes the signal into messages and into the queue's status
 * file, which holds it as text. So this file pins that a name is kept as
 * it is, that a number becomes text that still reads as a signal, and
 * that no signal stays `null`.
 */
describe("ExitSignalName", () =>
{
    test("a named signal is written by its name", () =>
    {
        expect(ExitSignalName.of("SIGTERM")).toBe("SIGTERM");
        expect(ExitSignalName.of("SIGKILL")).toBe("SIGKILL");
    });

    test("a signal reported by number is written as text that names the number", () =>
    {
        const realTimeSignalName: string | null = ExitSignalName.of(34);

        expect(realTimeSignalName).toBe("signal 34");
        expect(typeof realTimeSignalName).toBe("string");
    });

    test("a process no signal ended has no signal name", () =>
    {
        expect(ExitSignalName.of(null)).toBeNull();
    });
});
