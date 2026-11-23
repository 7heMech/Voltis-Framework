import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname as dirnamePath, join as joinPath } from "node:path";

import { ApplicationSourceWatch } from "@voltis/modules/Console/Development/ApplicationSourceWatch";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";

/**
 * The watch `voltis dev` restarts the server from, over real files. It
 * must hear every way an editor or a tool changes the source: an edit,
 * a save that writes a new file over the old one, a new folder, a
 * deletion, a file made in the root after the watch began, and a
 * watched folder removed and made again, which on Linux leaves the
 * folder's old watcher hearing nothing. It reports every change and
 * leaves the choosing to its listener. Cases that wait on the operating
 * system's notifications are slow-gated.
 */
const slowTest = test.skipIf(slowTestsEnabled() === false);

/** How long a case waits for a change to be reported. */
const REPORT_WAIT_MS = 3_000;

describe("ApplicationSourceWatch", () =>
{
    let applicationRoot: string;
    let reportedChanges: string[];
    let reportedFailures: { readonly folder: string; readonly failure: unknown }[];
    let sourceWatch: ApplicationSourceWatch | null;

    beforeEach(() =>
    {
        applicationRoot = realpathSync(mkdtempSync(joinPath(tmpdir(), "voltis-source-watch-")));
        reportedChanges = [];
        reportedFailures = [];
        sourceWatch = null;

        for (const folder of ["modules/Calendar", "shared", "bootstrap", "public"])
        {
            mkdirSync(joinPath(applicationRoot, folder), { recursive: true });
        }

        writeFile("modules/Calendar/CalendarModule.ts", "export {};\n");
        writeFile("main.ts", "export {};\n");
    });

    afterEach(() =>
    {
        sourceWatch?.close();
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    function writeFile(relativePath: string, content: string = "export {};\n"): void
    {
        const absolutePath = joinPath(applicationRoot, relativePath);

        mkdirSync(dirnamePath(absolutePath), { recursive: true });
        writeFileSync(absolutePath, content, "utf-8");
    }

    function startWatch(): ApplicationSourceWatch
    {
        sourceWatch = new ApplicationSourceWatch({
            applicationRoot: applicationRoot,
            onChange: (relativePath) =>
            {
                reportedChanges.push(relativePath);
            },
            onFailure: (folder, failure) =>
            {
                reportedFailures.push({ folder: folder, failure: failure });
            },
        });
        sourceWatch.start();

        return sourceWatch;
    }

    /** Waits until `relativePath` has been reported, and says whether it was. */
    async function hasBeenReported(relativePath: string): Promise<boolean>
    {
        const deadline = performance.now() + REPORT_WAIT_MS;

        while (reportedChanges.includes(relativePath) === false && performance.now() < deadline)
        {
            await Bun.sleep(10);
        }

        return reportedChanges.includes(relativePath);
    }

    /**
     * Writes `relativePath` until it is reported, as a case does once it
     * has changed what the watch watches: the operating system can take
     * a moment to start watching a folder that was just made.
     */
    async function writeUntilReported(relativePath: string): Promise<boolean>
    {
        const deadline = performance.now() + REPORT_WAIT_MS;

        while (reportedChanges.includes(relativePath) === false && performance.now() < deadline)
        {
            writeFile(relativePath, `export const written = ${Date.now()};\n`);
            await Bun.sleep(50);
        }

        return reportedChanges.includes(relativePath);
    }

    /**
     * Start the watch and wait until it is live: a watch the operating
     * system has only just opened can miss a change made at once after
     * it, so a priming file in each watched area is written until it is
     * reported, and the reports are then cleared for the case.
     */
    async function startLiveWatch(): Promise<ApplicationSourceWatch>
    {
        const watch = startWatch();

        for (const primingFile of [".priming", "modules/.priming"])
        {
            if (await writeUntilReported(primingFile) === false)
            {
                throw new Error(`The watch never reported ${primingFile}, so it could not be shown to be live.`);
            }
        }

        reportedChanges.length = 0;

        return watch;
    }

    slowTest("an edit to a file in a watched folder is reported by its path from the root", async () =>
    {
        await startLiveWatch();
        writeFile("modules/Calendar/CalendarModule.ts", "export const edited = true;\n");

        expect(await hasBeenReported("modules/Calendar/CalendarModule.ts")).toBe(true);
    }, 10_000);

    slowTest("a save that writes a new file over the old one is reported", async () =>
    {
        await startLiveWatch();
        writeFile("modules/Calendar/.CalendarModule.ts.tmp", "export const replaced = true;\n");
        renameSync(
            joinPath(applicationRoot, "modules/Calendar/.CalendarModule.ts.tmp"),
            joinPath(applicationRoot, "modules/Calendar/CalendarModule.ts")
        );

        expect(await hasBeenReported("modules/Calendar/CalendarModule.ts")).toBe(true);
    }, 10_000);

    slowTest("a file in a new nested folder is reported", async () =>
    {
        await startLiveWatch();

        expect(await writeUntilReported("modules/Calendar/Domain/Events/EventCreated.ts")).toBe(true);
    }, 10_000);

    slowTest("a deletion is reported", async () =>
    {
        await startLiveWatch();
        rmSync(joinPath(applicationRoot, "modules/Calendar/CalendarModule.ts"));

        expect(await hasBeenReported("modules/Calendar/CalendarModule.ts")).toBe(true);
    }, 10_000);

    slowTest("a file made in the root after the watch began is reported, since the root is watched as a folder", async () =>
    {
        await startLiveWatch();
        writeFile(".env", "APP_NAME=Shop\n");

        expect(await hasBeenReported(".env")).toBe(true);
    }, 10_000);

    slowTest("a file is reported whatever its name: the listener decides which changes matter", async () =>
    {
        await startLiveWatch();
        writeFile("modules/Calendar/.CalendarModule.ts.swp", "swap\n");

        expect(await hasBeenReported("modules/Calendar/.CalendarModule.ts.swp")).toBe(true);
    }, 10_000);

    slowTest("a watched folder removed and made again is watched afresh, and its own name is reported", async () =>
    {
        await startLiveWatch();
        rmSync(joinPath(applicationRoot, "modules"), { recursive: true, force: true });

        expect(await hasBeenReported("modules")).toBe(true);

        mkdirSync(joinPath(applicationRoot, "modules/Billing"), { recursive: true });

        expect(await writeUntilReported("modules/Billing/BillingModule.ts")).toBe(true);
    }, 15_000);

    slowTest("a watched folder that is not there at the start is watched once it appears", async () =>
    {
        await startLiveWatch();
        mkdirSync(joinPath(applicationRoot, "config"));

        expect(await hasBeenReported("config")).toBe(true);
        expect(await writeUntilReported("config/app.ts")).toBe(true);
    }, 10_000);

    slowTest("nothing is reported after close()", async () =>
    {
        (await startLiveWatch()).close();
        writeFile("modules/Calendar/CalendarModule.ts", "export const afterClose = true;\n");
        writeFile(".env", "APP_NAME=Shop\n");
        await Bun.sleep(300);

        expect(reportedChanges).toEqual([]);
    }, 10_000);

    test("a root that cannot be watched is reported as the root's failure, naming it '.'", () =>
    {
        rmSync(applicationRoot, { recursive: true, force: true });
        startWatch();

        expect(reportedFailures.map((reported) => reported.folder)).toEqual(["."]);
        expect((reportedFailures[0]?.failure as NodeJS.ErrnoException | undefined)?.code).toBe("ENOENT");
    });

    test("close() can be called more than once", () =>
    {
        const watch = startWatch();

        watch.close();

        expect(() => watch.close()).not.toThrow();
    });
});
