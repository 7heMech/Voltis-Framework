import { describe, expect, test } from "bun:test";

import { AnsiMode } from "@voltis/modules/Console/Io/AnsiMode";
import { ConsoleIo, type ConsoleIoStreams } from "@voltis/modules/Console/Io/ConsoleIo";
import { Verbosity } from "@voltis/modules/Console/Io/Verbosity";
import { VoltisBanner } from "@voltis/modules/Console/Io/VoltisBanner";

/**
 * The figlet-backed framework banner. `render()` returns the ASCII art
 * when the lazily-imported library is available, and `null` when the
 * import or font fails — callers skip the banner rather than crash.
 * The import-failure branch itself is only reachable in an
 * externalised production bundle, so these tests cover the rendering
 * contract and the `ConsoleIo` quiet gate around it.
 */

type CapturedStreams = {
    readonly streams: ConsoleIoStreams;
    readonly stdout: () => string;
    readonly stderr: () => string;
};

function createCapturedStreams(): CapturedStreams
{
    let stdoutText = "";
    let stderrText = "";

    const stdoutStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stdoutText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    const stderrStream = {
        isTTY: false,
        write: function (chunk: string): boolean
        {
            stderrText += chunk;

            return true;
        },
    } as unknown as NodeJS.WriteStream;

    return {
        streams: { stdout: stdoutStream, stderr: stderrStream },
        stdout: () => stdoutText,
        stderr: () => stderrText,
    };
}

function createIo(verbosity: Verbosity, streams: ConsoleIoStreams): ConsoleIo
{
    return new ConsoleIo({ verbosity: verbosity, interactive: false, ansiMode: AnsiMode.Never }, streams);
}

/** Broken-library warnings are exercised in LazyLibraryDegradation.test.ts — these tests discard them. */
const discardWarning = (_message: string): void => {};

describe("VoltisBanner", () => {
    describe("render", () => {
        test("renders multi-line figlet art for the default \"Voltis\" text", async () => {
            const banner = await new VoltisBanner(discardWarning).render();

            expect(banner).not.toBeNull();

            const art = banner as string;
            const artLines = art.split("\n");

            // Figlet's Standard font draws big letters from ASCII strokes
            // across several rows — the recognisable banner signature.
            expect(artLines.length).toBeGreaterThanOrEqual(5);
            expect(art).toContain("_");
            expect(art).toContain("|");
            expect(art).toContain("\\");
        });

        test("renders the supplied text rather than a hardcoded banner", async () => {
            const bannerRenderer = new VoltisBanner(discardWarning);
            const defaultArt = await bannerRenderer.render();
            const customArt = await bannerRenderer.render("Hi");

            expect(customArt).not.toBeNull();
            expect(customArt).not.toBe(defaultArt);
        });

        test("text with no figlet glyphs yields empty art rather than a failure", async () => {
            // Figlet's Standard font has no CJK glyphs; it degrades to an
            // empty string — the null fallback is reserved for the library
            // itself being unavailable.
            const banner = await new VoltisBanner(discardWarning).render("漢");

            expect(banner).toBe("");
        });
    });

    describe("ConsoleIo.banner", () => {
        test("writes the banner art to stdout at normal verbosity", async () => {
            const captured = createCapturedStreams();
            const io = createIo(Verbosity.Normal, captured.streams);

            await io.banner();

            const output = captured.stdout();

            expect(output.split("\n").length).toBeGreaterThanOrEqual(5);
            expect(output).toContain("_");
            expect(output).toContain("|");
            expect(captured.stderr()).toBe("");
        });

        test("is suppressed entirely under --quiet", async () => {
            const captured = createCapturedStreams();
            const io = createIo(Verbosity.Quiet, captured.streams);

            await io.banner();

            expect(captured.stdout()).toBe("");
            expect(captured.stderr()).toBe("");
        });
    });
});
