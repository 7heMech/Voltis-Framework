import { describe, expect, test } from "bun:test";

import { DatabaseFrameworkModule } from "@voltis/modules/Database/DatabaseFrameworkModule";
import { EventsFrameworkModule } from "@voltis/modules/Events/EventsFrameworkModule";
import { PaginationFrameworkModule } from "@voltis/modules/Pagination/PaginationFrameworkModule";
import { QueueFrameworkModule } from "@voltis/modules/Queue/QueueFrameworkModule";
import { frameworkModules } from "@voltis/modules/System/FrameworkModules";

/**
 * The order dependencies the framework module array carries, pinned by class
 * identity over the real array. Position sequences register-vs-register (and
 * boot-vs-boot), and the shutdown pass runs the array in reverse, so it is
 * load-bearing exactly where one module's hook reads what another's produced
 * or still needs it standing — so each pin names the reason.
 */

function positionOf(moduleClass: abstract new (...args: never[]) => unknown): number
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
});
