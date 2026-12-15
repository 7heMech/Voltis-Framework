import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { VoltisDependency } from "../src/VoltisDependency";

/**
 * The `voltis` entry a new app declares. By default it is the patch
 * releases of the command's own minor, which is what keeps an app made
 * with `create-voltis@0.1.x` on a framework its starter was written for.
 * `--voltis` replaces it with an exact version or a packed file, and
 * anything else is refused rather than written into the app's
 * `package.json` for `bun install` to fail on.
 */

const CREATE_VOLTIS_ROOT = fileURLToPath(new URL("../", import.meta.url));
const PACKAGE_MANIFEST_PATH = fileURLToPath(new URL("../package.json", import.meta.url));

describe("VoltisDependency", () =>
{
    describe("rangeForCreatorVersion()", () =>
    {
        test.each([
            ["0.1.0", "~0.1.0"],
            ["0.1.7", "~0.1.0"],
            ["1.12.3", "~1.12.0"],
            ["0.2.0-beta.1", "~0.2.0"],
        ])("gives create-voltis %s's minor from its first patch release, %s", (creatorVersion, expectedRange) =>
        {
            expect(VoltisDependency.rangeForCreatorVersion(creatorVersion)).toBe(expectedRange);
        });

        test.each([
            ["latest"],
            ["1.2"],
            [""],
        ])("throws for '%s', which names no minor", (creatorVersion) =>
        {
            expect(() => VoltisDependency.rangeForCreatorVersion(creatorVersion)).toThrow(`create-voltis's own version, '${creatorVersion}'`);
        });
    });

    describe("fromOption()", () =>
    {
        test.each([
            ["0.1.2"],
            ["0.1.2-rc.1"],
            ["1.0.0+build.5"],
        ])("takes the version %s as it is", (optionValue) =>
        {
            expect(VoltisDependency.fromOption(optionValue, CREATE_VOLTIS_ROOT)).toEqual({ outcome: "accepted", value: optionValue });
        });

        test("takes a file's path, read from the working folder, as file: and its absolute path", () =>
        {
            expect(VoltisDependency.fromOption("package.json", CREATE_VOLTIS_ROOT)).toEqual({
                outcome: "accepted",
                value: `file:${PACKAGE_MANIFEST_PATH}`,
            });
        });

        test("takes an absolute path as it is", () =>
        {
            expect(VoltisDependency.fromOption(PACKAGE_MANIFEST_PATH, "/")).toEqual({
                outcome: "accepted",
                value: `file:${PACKAGE_MANIFEST_PATH}`,
            });
        });

        test.each([
            ["a range, which is not an exact version", "^0.1.0"],
            ["a dist-tag", "latest"],
            ["a file that does not exist", "voltis-9.9.9.tgz"],
            ["a folder", "src"],
        ])("refuses %s, naming the value", (_, optionValue) =>
        {
            expect(VoltisDependency.fromOption(optionValue, CREATE_VOLTIS_ROOT)).toEqual({
                outcome: "refused",
                reason: `--voltis names neither a version, such as 0.1.2, nor a file that exists: '${optionValue}'.`,
            });
        });
    });
});
