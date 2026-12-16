import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { TemporaryDiskCasing } from "#voltis/modules/Testing/Internal/Fixtures/TemporaryDiskCasing";

/**
 * The probe a suite gates its disk-dependent cases on. A wrong answer
 * either runs a case on a disk it cannot hold on, or skips the case on
 * the disk that is its only proof, so the answer is compared with a
 * lookup made here, never read off the probe's own steps. Each case
 * points the temp directory at a directory of its own, which also lets
 * it see where the probe worked and whether it cleaned up.
 */

let privateTemporaryDirectory: string;
let savedTemporaryDirectory: string | undefined;

beforeEach(() => {
    savedTemporaryDirectory = process.env["TMPDIR"];
    privateTemporaryDirectory = mkdtempSync(joinPath(tmpdir(), "voltis-case-probe-test-"));
    process.env["TMPDIR"] = privateTemporaryDirectory;
});

afterEach(() => {
    if (savedTemporaryDirectory === undefined)
    {
        delete process.env["TMPDIR"];
    }
    else
    {
        process.env["TMPDIR"] = savedTemporaryDirectory;
    }

    rmSync(privateTemporaryDirectory, { recursive: true, force: true });
});

describe("TemporaryDiskCasing", () => {
    test("declares a displayName naming the class as written", () => {
        expect(TemporaryDiskCasing.displayName).toBe("TemporaryDiskCasing");
    });

    test("answers as the disk does: true exactly when a file is found by another casing of its name", () => {
        writeFileSync(joinPath(privateTemporaryDirectory, "observed.ts"), "", "utf-8");
        const foundByAnotherCasing = existsSync(joinPath(privateTemporaryDirectory, "OBSERVED.ts"));

        expect(TemporaryDiskCasing.matchesNamesCaseInsensitively()).toBe(foundByAnotherCasing);
    });

    test("removes the directory it made, leaving the temp directory as it found it", () => {
        TemporaryDiskCasing.matchesNamesCaseInsensitively();

        expect(readdirSync(privateTemporaryDirectory)).toEqual([]);
    });

    test("probes the disk the temp directory names: one that does not exist fails the probe loudly rather than answering for another disk", () => {
        process.env["TMPDIR"] = joinPath(privateTemporaryDirectory, "missing");
        let probeFailure: unknown = null;

        try
        {
            TemporaryDiskCasing.matchesNamesCaseInsensitively();
        }
        catch (error)
        {
            probeFailure = error;
        }

        expect((probeFailure as { code?: unknown } | null)?.code).toBe("ENOENT");
    });
});
