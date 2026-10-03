import { describe, expect, test } from "bun:test";
import { ProcessStreamCapture } from "./ProcessStreamCapture";

describe("ProcessStreamCapture.during", () => {
    test("captures each stream separately, in write order, and hands back the operation's result", async () => {
        const captured = await ProcessStreamCapture.during(async () => {
            process.stdout.write("first ");
            process.stderr.write("warning");
            process.stdout.write("second");

            return 42;
        });

        expect(captured).toEqual({ result: 42, stdout: "first second", stderr: "warning" });
    });

    test("byte chunks are decoded as UTF-8 — a multi-byte character survives the capture", async () => {
        // "🙂" is four UTF-8 bytes written in one chunk; a decode in any
        // other encoding would replace or mangle it.
        const captured = await ProcessStreamCapture.during(async () => {
            process.stdout.write(new TextEncoder().encode("paid 🙂"));
        });

        expect(captured.stdout).toBe("paid 🙂");
    });

    test("the real streams are restored after the operation settles — including when it rejects", async () => {
        const originalStdoutWrite = process.stdout.write;
        const originalStderrWrite = process.stderr.write;

        await ProcessStreamCapture.during(async () => undefined);

        const outcome = await ProcessStreamCapture.during(async () => {
            throw new Error("command crashed");
        }).then(
            () => "fulfilled",
            (failure: unknown) => String(failure)
        );

        expect(outcome).toBe("Error: command crashed");
        expect(process.stdout.write).toBe(originalStdoutWrite);
        expect(process.stderr.write).toBe(originalStderrWrite);
    });
});
