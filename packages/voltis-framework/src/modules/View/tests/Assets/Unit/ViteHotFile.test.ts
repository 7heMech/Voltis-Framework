import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { installCapturingLogger, warningsCapturedBy } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturedLogEntry, CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { FrontEndBuildFiles } from "#voltis/modules/Testing/Internal/View/FrontEndBuildFiles";
import { ViteHotFile } from "#voltis/modules/View/Assets/ViteHotFile";

/**
 * The hot file says "load the front end from this address", and the
 * address is written into every page and into its content security
 * policy. It is a file on disk, so it is never trusted: a file whose
 * bytes are not UTF-8, that is larger than an address can be, or whose
 * text is not an origin and nothing more, is ignored as if no
 * development server were running. The reason is logged once, and again
 * only after the problem changes, with nothing of the file's text in
 * the record.
 *
 * The file is opened at most once a second, so the page and its
 * response's headers, read moments apart, see one answer.
 *
 * The reader is built only in development; that it is never built in
 * another environment, whatever is on disk, is pinned through
 * `AssetTagRenderer.forApplication()` in its own suite.
 */

const ORIGIN = "http://localhost:5173";

function problemsIn(warnings: readonly CapturedLogEntry[]): readonly string[]
{
    return warnings.map((warning) =>
    {
        const problemStart = warning.message.indexOf("server: ") + "server: ".length;

        return warning.message.slice(problemStart, warning.message.indexOf(". The Vite plugin writes this file"));
    });
}

describe("ViteHotFile", () =>
{
    let applicationRoot: string;
    let files: FrontEndBuildFiles;
    let transport: CapturingTransport;
    let restoreLogger: () => void;
    let nowMs: number;
    let nowSpy: ReturnType<typeof spyOn>;

    beforeEach(() =>
    {
        applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-vite-hot-file-"));
        files = new FrontEndBuildFiles(applicationRoot);
        ({ transport, restore: restoreLogger } = installCapturingLogger());
        nowMs = 10_000;
        nowSpy = spyOn(performance, "now").mockImplementation(() => nowMs);
    });

    afterEach(() =>
    {
        nowSpy.mockRestore();
        restoreLogger();
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    /** The origin read a reading later, past the one-second lifetime of the last. */
    function nextReading(hotFile: ViteHotFile): string | null
    {
        nowMs += 1_000;

        return hotFile.frontEndDevelopmentServerOrigin();
    }

    describe("what it reads", () =>
    {
        test("no file is the ordinary case: no development server, and nothing logged", async () =>
        {
            expect(new ViteHotFile(files.paths.hotFile).frontEndDevelopmentServerOrigin()).toBeNull();
            expect(await warningsCapturedBy(transport)).toEqual([]);
        });

        test.each([
            ["an origin", ORIGIN, ORIGIN],
            ["an https origin with no port", "https://vite.example.test", "https://vite.example.test"],
            ["an IPv6 origin", "http://[::1]:5173", "http://[::1]:5173"],
            ["an origin with the newline an editor adds", `${ORIGIN}\n`, ORIGIN],
            ["an origin with spaces around it", `  ${ORIGIN}\t`, ORIGIN],
        ])("a file holding %s gives that origin", async (_label, content, origin) =>
        {
            files.writeHotFile(content);

            expect(new ViteHotFile(files.paths.hotFile).frontEndDevelopmentServerOrigin()).toBe(origin);
            expect(await warningsCapturedBy(transport)).toEqual([]);
        });
    });

    describe("a file that is not an origin", () =>
    {
        test.each([
            ["bytes that are not UTF-8", new Uint8Array([0x68, 0x74, 0xff, 0xfe]), "its content is not UTF-8 text"],
            ["more bytes than an address can be", `${ORIGIN}${" ".repeat(2_100)}`, "the file is larger than a server's address can be"],
            ["nothing", "", "its content is empty"],
            ["text that is not a URL", "not an address", "its content is not a URL"],
            ["a path after the port", `${ORIGIN}/hidden-path`, "its content holds a path after the port"],
            ["a query", `${ORIGIN}/?hidden-query=1`, "its content holds a query or a fragment"],
            ["a user name", "http://hidden-user@localhost:5173", "its content holds a user name or a password"],
            ["another scheme", "javascript:alert(1)", "its content does not start with http:// or https://"],
            ["a policy written after the origin", `${ORIGIN} ; script-src *`, "its content is not a URL"],
            ["port 0", "http://localhost:0", "its content names port 0, which asks for any free port and is never the port a server listens on"],
        ])("a file holding %s is ignored, and the reason is logged, naming the file", async (_label, content, problem) =>
        {
            files.writeHotFile(content);

            expect(new ViteHotFile(files.paths.hotFile).frontEndDevelopmentServerOrigin()).toBeNull();

            const warnings = await warningsCapturedBy(transport);

            expect(problemsIn(warnings)).toEqual([problem]);
            expect(warnings[0]?.context).toEqual({ file: files.paths.hotFile });
        });

        test("2,048 bytes is the most a file may hold: one byte more is refused before it is decoded", async () =>
        {
            const padding = " ".repeat(2_048 - ORIGIN.length);

            files.writeHotFile(`${ORIGIN}${padding}`);
            expect(new ViteHotFile(files.paths.hotFile).frontEndDevelopmentServerOrigin()).toBe(ORIGIN);

            files.writeHotFile(`${ORIGIN}${padding} `);
            expect(new ViteHotFile(files.paths.hotFile).frontEndDevelopmentServerOrigin()).toBeNull();
            expect(problemsIn(await warningsCapturedBy(transport))).toEqual(["the file is larger than a server's address can be"]);
        });

        test("nothing of the file's text is in the record, however the text is wrong", async () =>
        {
            files.writeHotFile("http://localhost:5173/SECRET-PATH?SECRET-QUERY");
            new ViteHotFile(files.paths.hotFile).frontEndDevelopmentServerOrigin();

            const recorded = JSON.stringify(await warningsCapturedBy(transport));

            expect(recorded).not.toContain("SECRET");
        });

        test("an origin written another way is named in the record as the origin it was read as, never as written", async () =>
        {
            files.writeHotFile("HTTP://LOCALHOST:5173");

            expect(new ViteHotFile(files.paths.hotFile).frontEndDevelopmentServerOrigin()).toBeNull();

            const warnings = await warningsCapturedBy(transport);

            expect(problemsIn(warnings)).toEqual(["its content is not written exactly as its origin, http://localhost:5173"]);
            expect(JSON.stringify(warnings)).not.toContain("LOCALHOST");
        });

        test("a file that cannot be read is ignored, naming the failure's code and nothing of the path's content", async () =>
        {
            mkdirSync(files.paths.hotFile, { recursive: true });

            expect(new ViteHotFile(files.paths.hotFile).frontEndDevelopmentServerOrigin()).toBeNull();
            expect(problemsIn(await warningsCapturedBy(transport))).toEqual(["the file could not be read (EISDIR)"]);
        });
    });

    describe("each problem logged once", () =>
    {
        test("a file that stays invalid is logged at its first reading only", async () =>
        {
            files.writeHotFile("not an address");

            const hotFile = new ViteHotFile(files.paths.hotFile);

            hotFile.frontEndDevelopmentServerOrigin();
            nextReading(hotFile);
            nextReading(hotFile);

            expect(problemsIn(await warningsCapturedBy(transport))).toEqual(["its content is not a URL"]);
        });

        test("a file that changes to another problem is logged again, for the new problem", async () =>
        {
            files.writeHotFile("not an address");

            const hotFile = new ViteHotFile(files.paths.hotFile);

            hotFile.frontEndDevelopmentServerOrigin();
            files.writeHotFile(`${ORIGIN}/a-path`);
            nextReading(hotFile);

            expect(problemsIn(await warningsCapturedBy(transport))).toEqual([
                "its content is not a URL",
                "its content holds a path after the port",
            ]);
        });

        test("a file that was valid in between, or not there in between, has its problem logged again", async () =>
        {
            files.writeHotFile("not an address");

            const hotFile = new ViteHotFile(files.paths.hotFile);

            hotFile.frontEndDevelopmentServerOrigin();
            files.writeHotFile(ORIGIN);
            expect(nextReading(hotFile)).toBe(ORIGIN);
            files.writeHotFile("not an address");
            nextReading(hotFile);
            files.removeHotFile();
            expect(nextReading(hotFile)).toBeNull();
            files.writeHotFile("not an address");
            nextReading(hotFile);

            expect(problemsIn(await warningsCapturedBy(transport))).toEqual([
                "its content is not a URL",
                "its content is not a URL",
                "its content is not a URL",
            ]);
        });
    });

    describe("one reading a second", () =>
    {
        test("within a second of a reading the file is not opened again, so a change is not yet seen", () =>
        {
            files.writeHotFile(ORIGIN);

            const hotFile = new ViteHotFile(files.paths.hotFile);

            expect(hotFile.frontEndDevelopmentServerOrigin()).toBe(ORIGIN);

            files.removeHotFile();
            nowMs += 999;

            expect(hotFile.frontEndDevelopmentServerOrigin()).toBe(ORIGIN);
        });

        test("a second after a reading the file is opened again, so a server that stopped is no longer named", () =>
        {
            files.writeHotFile(ORIGIN);

            const hotFile = new ViteHotFile(files.paths.hotFile);

            hotFile.frontEndDevelopmentServerOrigin();
            files.removeHotFile();
            nowMs += 1_000;

            expect(hotFile.frontEndDevelopmentServerOrigin()).toBeNull();
        });

        test("a server that starts while none was running is seen at the first reading a second later", () =>
        {
            const hotFile = new ViteHotFile(files.paths.hotFile);

            expect(hotFile.frontEndDevelopmentServerOrigin()).toBeNull();

            files.writeHotFile(ORIGIN);

            expect(hotFile.frontEndDevelopmentServerOrigin()).toBeNull();
            expect(nextReading(hotFile)).toBe(ORIGIN);
        });
    });
});
