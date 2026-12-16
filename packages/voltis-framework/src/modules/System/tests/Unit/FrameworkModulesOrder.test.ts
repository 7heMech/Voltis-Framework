import { describe, expect, test } from "bun:test";
import { basename, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { AuthFrameworkModule } from "#voltis/modules/Auth/AuthFrameworkModule";
import { DatabaseFrameworkModule } from "#voltis/modules/Database/DatabaseFrameworkModule";
import { EventsFrameworkModule } from "#voltis/modules/Events/EventsFrameworkModule";
import { HashingFrameworkModule } from "#voltis/modules/Hashing/HashingFrameworkModule";
import { MailFrameworkModule } from "#voltis/modules/Mail/MailFrameworkModule";
import { PaginationFrameworkModule } from "#voltis/modules/Pagination/PaginationFrameworkModule";
import { QueueFrameworkModule } from "#voltis/modules/Queue/QueueFrameworkModule";
import { SessionFrameworkModule } from "#voltis/modules/Session/SessionFrameworkModule";
import { frameworkModules } from "#voltis/modules/System/FrameworkModules";

/**
 * The order dependencies the framework module array carries, pinned by class
 * identity over the real array. Position sequences register-vs-register (and
 * boot-vs-boot), and the shutdown pass runs the array in reverse, so it is
 * load-bearing exactly where one module's hook reads what another's produced
 * or still needs it standing — so each pin names the reason. A position no
 * hook depends on is left free, so adding a module moves only what it must.
 */

type ModuleClass = abstract new (...args: never[]) => unknown;

function positionOf(moduleClass: ModuleClass): number
{
    return frameworkModules.findIndex((frameworkModule) => frameworkModule instanceof moduleClass);
}

describe("the framework module array", () => {
    test("PaginationFrameworkModule precedes DatabaseFrameworkModule — Database's register() reads the validated pagination tree", () => {
        expect(positionOf(PaginationFrameworkModule)).toBeGreaterThanOrEqual(0);
        expect(positionOf(PaginationFrameworkModule)).toBeLessThan(positionOf(DatabaseFrameworkModule));
    });

    test("EventsFrameworkModule precedes DatabaseFrameworkModule — Database's register() connects to the bound dispatcher, and at shutdown the dispatcher closes after Database's hooks", () => {
        expect(positionOf(EventsFrameworkModule)).toBeGreaterThanOrEqual(0);
        expect(positionOf(EventsFrameworkModule)).toBeLessThan(positionOf(DatabaseFrameworkModule));
    });

    test("EventsFrameworkModule precedes SessionFrameworkModule — Session's register() takes the path its events are dispatched through from the bound dispatcher", () => {
        expect(positionOf(SessionFrameworkModule)).toBeGreaterThanOrEqual(0);
        expect(positionOf(EventsFrameworkModule)).toBeLessThan(positionOf(SessionFrameworkModule));
    });

    test("EventsFrameworkModule precedes MailFrameworkModule — Mail's register() takes the path its events are dispatched through from the bound dispatcher", () => {
        expect(positionOf(MailFrameworkModule)).toBeGreaterThanOrEqual(0);
        expect(positionOf(EventsFrameworkModule)).toBeLessThan(positionOf(MailFrameworkModule));
    });

    test("HashingFrameworkModule precedes AuthFrameworkModule — Auth's register() takes the hash manager from the slot Hashing's register() binds", () => {
        expect(positionOf(AuthFrameworkModule)).toBeGreaterThanOrEqual(0);
        expect(positionOf(HashingFrameworkModule)).toBeGreaterThanOrEqual(0);
        expect(positionOf(HashingFrameworkModule)).toBeLessThan(positionOf(AuthFrameworkModule));
    });

    test("EventsFrameworkModule precedes AuthFrameworkModule — Auth's register() takes the path its events are dispatched through from the bound dispatcher", () => {
        expect(positionOf(EventsFrameworkModule)).toBeLessThan(positionOf(AuthFrameworkModule));
    });

    test("SessionFrameworkModule precedes AuthFrameworkModule — Auth's register() reads the session settings Session's register() has validated", () => {
        expect(positionOf(SessionFrameworkModule)).toBeLessThan(positionOf(AuthFrameworkModule));
    });

    test("AuthFrameworkModule precedes DatabaseFrameworkModule — Database and Queue stay the last two entries, the first two to shut down", () => {
        expect(positionOf(AuthFrameworkModule)).toBeLessThan(positionOf(DatabaseFrameworkModule));
    });

    test("EventsFrameworkModule precedes QueueFrameworkModule — at shutdown a job's listeners can still be reached while the queue closes", () => {
        expect(positionOf(EventsFrameworkModule)).toBeLessThan(positionOf(QueueFrameworkModule));
    });

    test("QueueFrameworkModule follows DatabaseFrameworkModule — the reverse-order shutdown pass closes the queue while a job still running can still query", () => {
        expect(positionOf(DatabaseFrameworkModule)).toBeGreaterThanOrEqual(0);
        expect(positionOf(QueueFrameworkModule)).toBeGreaterThan(positionOf(DatabaseFrameworkModule));
    });

    test("QueueFrameworkModule is the last entry, with DatabaseFrameworkModule before it — the shutdown pass reaches them first, while every other module still stands", () => {
        expect(positionOf(QueueFrameworkModule)).toBe(frameworkModules.length - 1);
        expect(positionOf(DatabaseFrameworkModule)).toBe(frameworkModules.length - 2);
    });

    test("holds an instance of every framework module in the tree — one left out would never register, boot or shut down", async () => {
        const modulesRoot = fileURLToPath(new URL("../../../", import.meta.url));
        const moduleFiles = [...new Bun.Glob("*/*FrameworkModule.ts").scanSync({ cwd: modulesRoot })]
            .filter((relativePath) => relativePath !== "System/FrameworkModule.ts");

        // A scan that found nothing would pass whatever the array held.
        expect(moduleFiles).toContain("Queue/QueueFrameworkModule.ts");

        const modulesLeftOut: string[] = [];

        for (const relativePath of moduleFiles)
        {
            const moduleExports = await import(joinPath(modulesRoot, relativePath)) as Record<string, ModuleClass>;
            const moduleClass = moduleExports[basename(relativePath, ".ts")];

            if (moduleClass === undefined || positionOf(moduleClass) < 0)
            {
                modulesLeftOut.push(relativePath);
            }
        }

        expect(modulesLeftOut).toEqual([]);
    });
});
