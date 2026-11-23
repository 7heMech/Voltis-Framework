import { describe, expect, test } from "bun:test";
import { join as joinPath } from "node:path";

import { PublicFileIndex } from "@voltis/modules/Http/PublicFiles/PublicFileIndex";
import { AssetPaths } from "@voltis/modules/View/Assets/AssetPaths";

/**
 * The Vite plugin writes the build, the hot file and, through `dev`, the
 * reload marker; the server reads them. Both take the paths from
 * `AssetPaths`, so the paths pinned here are the ones the two sides
 * agree on. The build folder sits in the public folder, so the server
 * serves the built files at the URL path the tags name.
 */

const APPLICATION_ROOT = "/srv/shop";

describe("AssetPaths", () =>
{
    test("the build is written to public/build and its files are addressed under /build/", () =>
    {
        expect(AssetPaths.BUILD_FOLDER).toBe("public/build");
        expect(AssetPaths.BUILD_URL_PATH).toBe("/build/");
    });

    test("the build folder is the public folder's build folder, so the server serves it at the URL path the tags name", () =>
    {
        const publicFolderPrefix = `${PublicFileIndex.FOLDER_NAME}/`;

        expect(AssetPaths.BUILD_FOLDER.startsWith(publicFolderPrefix)).toBe(true);
        expect(`/${AssetPaths.BUILD_FOLDER.slice(publicFolderPrefix.length)}/`).toBe(AssetPaths.BUILD_URL_PATH);
    });

    test("every file is under the application's root, at the path Vite and the dev command write it to", () =>
    {
        const paths = new AssetPaths(APPLICATION_ROOT);

        expect(paths.applicationRoot).toBe(APPLICATION_ROOT);
        expect(paths.manifestFile).toBe(joinPath(APPLICATION_ROOT, "public/build/.vite/manifest.json"));
        expect(paths.hotFile).toBe(joinPath(APPLICATION_ROOT, "storage/framework/vite.hot"));
        expect(paths.reloadMarkerFile).toBe(joinPath(APPLICATION_ROOT, "storage/framework/vite.reload"));
    });

    test("a root given with a closing slash gives the same paths", () =>
    {
        expect(new AssetPaths(`${APPLICATION_ROOT}/`).hotFile).toBe(new AssetPaths(APPLICATION_ROOT).hotFile);
    });
});
