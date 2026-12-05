import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { relative as relativePath } from "node:path";

import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { LinksProbeApp } from "@voltis/modules/Testing/Internal/Auth/LinksProbeApp";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { FixtureOverrides } from "@voltis/modules/Testing/Internal/Fixtures/FixtureComposer";

/**
 * The overrides that add the `LinksProbe` module to an auth live app,
 * checked here with no server: serving the app is exercised by the live
 * cases of links, codes and the change of email address, which are all
 * composed from these overrides. A path that named no committed file, a
 * file composed somewhere other than the path its header names, or a
 * module file left out would leave those cases without routes.
 */

/** The committed file each override copies, with the path it is composed at. */
function copiedFilesOf(overrides: FixtureOverrides): readonly (readonly [string, string])[]
{
    return Object.entries(overrides).map(([composedPath, override]) =>
    {
        if ("copyFrom" in override === false)
        {
            throw new Error(`The override for ${composedPath} copies no committed file.`);
        }

        return [composedPath, override.copyFrom] as const;
    });
}

/** Every file under the `LinksProbe` module's committed directory, as a path from the fixture's `overrides/`. */
function committedModuleFiles(): string[]
{
    const overridesRoot = LiveApp.overridePath("", AuthLiveApp.OVERRIDES_BASE);
    const moduleRoot = LiveApp.overridePath("modules/LinksProbe", AuthLiveApp.OVERRIDES_BASE);

    return readdirSync(moduleRoot, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relativePath(overridesRoot, `${entry.parentPath}/${entry.name}`))
        .toSorted();
}

describe("LinksProbeApp", () =>
{
    test("module() composes each of the module's committed files at the path it is committed at, and every file the module commits", () =>
    {
        const overrides = LinksProbeApp.module();

        expect(Object.keys(overrides)).toEqual([...LinksProbeApp.MODULE_PATHS]);
        expect([...LinksProbeApp.MODULE_PATHS].toSorted()).toEqual(committedModuleFiles());

        for (const [composedPath, committedFile] of copiedFilesOf(overrides))
        {
            expect(existsSync(committedFile)).toBe(true);
            expect(committedFile.endsWith(`/overrides/${composedPath}`)).toBe(true);
        }
    });

    test("every committed file opens with the composed-over header naming the path it is composed at", () =>
    {
        for (const [composedPath, committedFile] of copiedFilesOf(LinksProbeApp.module()))
        {
            const [headerLine] = readFileSync(committedFile, "utf-8").split("\n");

            expect(headerLine).toBe(`// Composed over \`queue-live-app\` as \`${composedPath}\`.`);
        }
    });
});
