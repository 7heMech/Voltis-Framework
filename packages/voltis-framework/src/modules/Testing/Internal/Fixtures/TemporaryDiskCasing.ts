import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

/**
 * How the disk the temp directories sit on treats the case of a file
 * name, for the cases of a suite that hold on one kind of disk only.
 * macOS matches names case-insensitively by default, so a file is
 * found by another casing of its name and two files whose names differ
 * only in case cannot sit side by side; Linux keeps them apart.
 *
 * Pattern of use inside a test file:
 *
 * ```ts
 * const caseSensitiveDiskTest = test.skipIf(TemporaryDiskCasing.matchesNamesCaseInsensitively());
 * ```
 */
export class TemporaryDiskCasing
{
    public static readonly displayName: string = "TemporaryDiskCasing";

    /**
     * Whether a file made in a temp directory is found by a path that
     * spells its name in another case. Probed afresh on every call, in
     * a directory of its own that is removed afterwards.
     */
    public static matchesNamesCaseInsensitively(): boolean
    {
        const probeDirectory = mkdtempSync(joinPath(tmpdir(), "voltis-case-probe-"));

        try
        {
            writeFileSync(joinPath(probeDirectory, "probe.ts"), "", "utf-8");

            return existsSync(joinPath(probeDirectory, "PROBE.ts"));
        }
        finally
        {
            rmSync(probeDirectory, { recursive: true, force: true });
        }
    }
}
