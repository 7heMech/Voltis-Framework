import { describe, expect, test } from "bun:test";

import { ScriptedSourceChangeWatcher } from "@voltis/modules/Testing/Internal/Console/ScriptedSourceChangeWatcher";

/**
 * `voltis dev`'s supervisor is tested against this watcher: the case
 * reports each change itself. A watcher that reported a change before
 * the supervisor opened the watch, or lost a close, would hide a watch
 * left open on one of the supervisor's ways out.
 */
describe("ScriptedSourceChangeWatcher", () =>
{
    test("a change and a failure reach the callbacks the watch was opened with", () =>
    {
        const watcher = new ScriptedSourceChangeWatcher();
        const changes: string[] = [];
        const failures: string[] = [];

        watcher.watch({
            applicationRoot: "/app",
            onChange: (relativePath) =>
            {
                changes.push(relativePath);
            },
            onFailure: (watchedFolder) =>
            {
                failures.push(watchedFolder);
            },
        });
        watcher.reportChange("modules/Calendar/CalendarModule.ts");
        watcher.reportFailure("modules", new Error("EMFILE"));

        expect(watcher.isWatching).toBe(true);
        expect(watcher.watchedRoot).toBe("/app");
        expect(changes).toEqual(["modules/Calendar/CalendarModule.ts"]);
        expect(failures).toEqual(["modules"]);
    });

    test("each close of the watch is counted", () =>
    {
        const watcher = new ScriptedSourceChangeWatcher();
        const watch = watcher.watch({ applicationRoot: "/app", onChange: () => undefined, onFailure: () => undefined });

        expect(watcher.closeCount).toBe(0);
        watch.close();
        watch.close();
        expect(watcher.closeCount).toBe(2);
    });

    test("reporting before the watch is opened fails loud, so a case cannot report into nothing", () =>
    {
        const watcher = new ScriptedSourceChangeWatcher();

        expect(watcher.isWatching).toBe(false);
        expect(watcher.watchedRoot).toBeNull();
        expect(() => watcher.reportChange("main.ts")).toThrow("has no open watch to report to");
    });
});
