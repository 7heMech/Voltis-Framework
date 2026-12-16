import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/**
 * What `bun run clean:package` runs: it removes the two `dist/` folders
 * `bun run build:package` and `bun run check:release` write, with the
 * built files and their records in them, so no file built from an older
 * commit is left to be published by mistake. The next build writes them
 * again.
 *
 * It runs from the repository and is never part of a bundle, so it finds
 * both packages' folders from its own location.
 */
const DIST_FOLDERS: readonly { readonly name: string; readonly path: string }[] = [
    { name: "packages/voltis-framework/dist", path: fileURLToPath(new URL("../dist", import.meta.url)) },
    { name: "packages/create-voltis/dist", path: fileURLToPath(new URL("../../create-voltis/dist", import.meta.url)) },
];

for (const distFolder of DIST_FOLDERS)
{
    if (existsSync(distFolder.path) === false)
    {
        console.log(`${distFolder.name}: nothing to remove.`);
        continue;
    }

    await rm(distFolder.path, { recursive: true, force: true });
    console.log(`${distFolder.name}: removed.`);
}
