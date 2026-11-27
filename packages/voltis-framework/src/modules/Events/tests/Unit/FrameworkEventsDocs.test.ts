import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * `docs/events/framework-events.md` lists every event the framework
 * dispatches, so an app's developer can find them in one place. A drift
 * guard: it scans the framework's real source for every class that
 * extends `FrameworkEvent` and reads the page, so a framework event
 * added without a line on the page, or a line left behind for an event
 * that was removed, fails here until both agree.
 */

const MODULES_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const DOCS_PAGE_PATH = fileURLToPath(new URL("../../../../../docs/events/framework-events.md", import.meta.url));

const FRAMEWORK_EVENT_CLASS = /export class (\w+) extends FrameworkEvent\b/g;

/** A table row on the page that names one event, as in "| `MailSentEvent` | …". */
const LISTED_EVENT = /^\| `(\w+Event)` \|/gm;

/** Every source file under `directory`, leaving out each module's tests. */
function sourceFilesUnder(directory: string): readonly string[]
{
    const files: string[] = [];

    for (const entry of readdirSync(directory, { withFileTypes: true }))
    {
        const entryPath = joinPath(directory, entry.name);

        if (entry.isDirectory() && entry.name !== "tests")
        {
            files.push(...sourceFilesUnder(entryPath));
        }
        else if (entry.isFile() && entry.name.endsWith(".ts"))
        {
            files.push(entryPath);
        }
    }

    return files;
}

function frameworkEventClassNames(): readonly string[]
{
    return sourceFilesUnder(MODULES_ROOT)
        .flatMap((filePath) => [...readFileSync(filePath, "utf-8").matchAll(FRAMEWORK_EVENT_CLASS)].map((match) => match[1] as string))
        .toSorted();
}

function eventsListedOnThePage(): readonly string[]
{
    return [...readFileSync(DOCS_PAGE_PATH, "utf-8").matchAll(LISTED_EVENT)].map((match) => match[1] as string).toSorted();
}

describe("the framework events page lists every framework event", () =>
{
    test("each class that extends FrameworkEvent has a row on the page, and the page lists no event the framework does not have", () =>
    {
        const frameworkEvents = frameworkEventClassNames();

        // The scan must find events at all, so a pattern that stopped
        // matching cannot pass by finding nothing on either side.
        expect(frameworkEvents).toContain("MailSentEvent");
        expect(frameworkEvents).toContain("SessionStartedEvent");
        expect(eventsListedOnThePage()).toEqual(frameworkEvents);
    });
});
