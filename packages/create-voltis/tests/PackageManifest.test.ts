import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { VoltisDependency } from "../src/VoltisDependency";

/**
 * What `create-voltis`'s own `package.json` promises a release. The
 * command writes a new app's `voltis` range from its own version, so its
 * major and minor must be the framework's, or a new app would ask for
 * releases other than those of the framework it was made with. Its `bin`
 * must lead to the entry, run by Bun. A publish from the folder would
 * skip the checks `bun run build:package` makes, so it is refused.
 */

type PackageManifest = {
    readonly version: string;
    readonly bin: Readonly<Record<string, string>>;
};

const CREATE_VOLTIS_ROOT = fileURLToPath(new URL("../", import.meta.url));
const FRAMEWORK_MANIFEST_PATH = fileURLToPath(new URL("../../voltis-framework/package.json", import.meta.url));

function manifestAt(manifestPath: string): PackageManifest
{
    return JSON.parse(readFileSync(manifestPath, "utf-8")) as PackageManifest;
}

/** The major and the minor of a version, as `0.1`. */
function minorLineOf(version: string): string
{
    return version.split(".").slice(0, 2).join(".");
}

describe("create-voltis's package.json", () =>
{
    test("keeps the framework's major and minor, so the range a new app gets holds the framework's version", () =>
    {
        const createVoltisVersion = manifestAt(joinPath(CREATE_VOLTIS_ROOT, "package.json")).version;
        const frameworkVersion = manifestAt(FRAMEWORK_MANIFEST_PATH).version;

        expect(minorLineOf(createVoltisVersion)).toBe(minorLineOf(frameworkVersion));
        expect(Bun.semver.satisfies(frameworkVersion, VoltisDependency.rangeForCreatorVersion(createVoltisVersion))).toBe(true);
    });

    test("names bin/create-voltis.ts as the create-voltis command, which starts with a shebang that runs it with Bun", () =>
    {
        const commandPath = manifestAt(joinPath(CREATE_VOLTIS_ROOT, "package.json")).bin["create-voltis"];

        expect(commandPath).toBe("./bin/create-voltis.ts");
        expect(readFileSync(joinPath(CREATE_VOLTIS_ROOT, commandPath ?? ""), "utf-8").split("\n")[0]).toBe("#!/usr/bin/env bun");
    });

    test("refuses a publish from its folder, naming the build that makes the file to publish", () =>
    {
        const publishCheck = Bun.spawnSync(["bun", "run", "prepublishOnly"], {
            cwd: CREATE_VOLTIS_ROOT,
            stdout: "pipe",
            stderr: "pipe",
        });

        expect(publishCheck.exitCode).toBe(1);
        expect(publishCheck.stdout.toString()).toContain("Run 'bun run build:package' at the repository's root");
    });
});
