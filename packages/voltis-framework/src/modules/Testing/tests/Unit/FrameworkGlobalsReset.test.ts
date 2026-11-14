import { afterEach, describe, expect, test } from "bun:test";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { GlobalServiceSlot } from "@voltis/modules/Container/GlobalSlots/GlobalServiceSlot";
import {
    hasGlobalQueueManager,
    setGlobalQueueManager,
} from "@voltis/modules/Queue/Internal/GlobalQueueManagerAccessor";
import type { QueueManager } from "@voltis/modules/Queue/QueueManager";
import { resetFrameworkGlobals } from "@voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * What the boot-isolation sweep must keep true: it can always run, and it
 * reaches every framework global, since a slot it misses leaks one test file's
 * boot into the next.
 *
 * The order of the resets is deliberately not pinned. Each clears its own slot
 * and reads no other, so only reopening the slots has to come first.
 */

const MODULES_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** Holds no slot, but is installed by a boot, so the sweep clears it. */
const COMPILED_ARTEFACTS_PATH = "System/CompiledArtefacts.ts";

/** The primitives themselves, which build a slot for a facade. */
const SLOT_PRIMITIVES_DIRECTORY = "Container/GlobalSlots/";

/** The sweep clears the config tree through a helper wrapping this reset. */
const SWEEP_CALL_FOR_RESET: Readonly<Record<string, string>> = {
    resetGlobalConfigState: "clearGlobalConfigState",
};

const STUB_QUEUE_MANAGER = {} as QueueManager;

function frameworkSourcePaths(): readonly string[]
{
    return [...new Bun.Glob("**/*.ts").scanSync({ cwd: MODULES_ROOT })]
        .filter((relativePath) => relativePath.includes("/tests/") === false);
}

function globalAccessorPaths(): readonly string[]
{
    return frameworkSourcePaths().filter((relativePath) =>
        /(^|\/)Global\w+Accessor\.ts$/.test(relativePath) || relativePath === COMPILED_ARTEFACTS_PATH
    );
}

async function readFrameworkSource(relativePath: string): Promise<string>
{
    return await Bun.file(joinPath(MODULES_ROOT, relativePath)).text();
}

/** The sweep's own statements, with its comments and imports left out. */
async function readSweepBody(): Promise<string>
{
    const source = await readFrameworkSource("Testing/Internal/System/FrameworkGlobalsReset.ts");
    const body = source.slice(source.indexOf("export function resetFrameworkGlobals"));

    return body.replace(/\/\/.*$/gm, "");
}

async function exportedResetsOf(relativePath: string): Promise<readonly string[]>
{
    const source = await readFrameworkSource(relativePath);

    return [...source.matchAll(/export function (reset\w+)\(/g)].map((match) => match[1] as string);
}

describe("resetFrameworkGlobals()", () =>
{
    afterEach(() =>
    {
        GlobalServiceSlot.unsealBinds();
        resetFrameworkGlobals();
    });

    test("reopens sealed slots before it resets any, so an app abandoned while serving cannot wedge the sweep with SlotSealedError", () =>
    {
        setGlobalQueueManager(STUB_QUEUE_MANAGER);
        GlobalServiceSlot.sealBinds();

        resetFrameworkGlobals();

        expect(hasGlobalQueueManager()).toBe(false);
    });

    test("is safe to run with nothing bound, and twice in a row, since a test's teardown runs whether or not its boot got that far", () =>
    {
        resetFrameworkGlobals();

        expect(() => resetFrameworkGlobals()).not.toThrow();
    });

    test("calls the reset of every global accessor, so a slot added without one fails here rather than leaking between test files", async () =>
    {
        const sweepBody = await readSweepBody();
        const accessorPaths = globalAccessorPaths();
        const accessorResets = (await Promise.all(accessorPaths.map(exportedResetsOf))).flat();

        // A scan that found nothing would pass whatever the sweep did.
        expect(accessorResets).toContain("resetGlobalQueueManager");
        expect(accessorResets).toContain("resetGlobalConfigState");
        expect(accessorResets).toContain("resetCompiledArtefactsForTesting");

        const missingFromSweep = accessorResets.filter(
            (resetName) => sweepBody.includes(`${SWEEP_CALL_FOR_RESET[resetName] ?? resetName}();`) === false
        );

        expect(missingFromSweep).toEqual([]);
    });

    test("finds a reset on every global accessor, since an accessor with none could never be swept", async () =>
    {
        const accessorsWithoutReset: string[] = [];

        for (const accessorPath of globalAccessorPaths())
        {
            if ((await exportedResetsOf(accessorPath)).length === 0)
            {
                accessorsWithoutReset.push(accessorPath);
            }
        }

        expect(accessorsWithoutReset).toEqual([]);
    });

    test("finds every slot framework source declares in a global accessor, so a slot under another file name cannot escape the scan", async () =>
    {
        const accessorPaths = globalAccessorPaths();
        const slotsOutsideAnAccessor: string[] = [];

        for (const sourcePath of frameworkSourcePaths())
        {
            if (sourcePath.startsWith(SLOT_PRIMITIVES_DIRECTORY))
            {
                continue;
            }

            const source = await readFrameworkSource(sourcePath);
            const declaresSlot = /new (GlobalServiceSlot|RequestScopedServiceSlot)\b/.test(source);

            if (declaresSlot && accessorPaths.includes(sourcePath) === false)
            {
                slotsOutsideAnAccessor.push(sourcePath);
            }
        }

        expect(slotsOutsideAnAccessor).toEqual([]);
    });
});
