import { describe, expect, test } from "bun:test";

import { WatchedSourcePaths } from "@voltis/modules/Console/Development/WatchedSourcePaths";

/**
 * `voltis dev` restarts the server for a change to anything the server
 * reads as it starts, and for nothing else. Browser code and a
 * front-end build are Vite's, which updates the open page itself, so a
 * restart there would reload the page and lose its state; and an
 * editor's own working files change many times a save. Each rule here
 * is one a restart that fires too often, or not at all, would break.
 */

describe("WatchedSourcePaths", () =>
{
    test("watches the server's own folders and the root's files, and nothing else by name", () =>
    {
        expect(WatchedSourcePaths.FOLDERS).toEqual(["modules", "shared", "config", "bootstrap", "public"]);
        expect(WatchedSourcePaths.ROOT_FILES).toEqual(["main.ts", "env.schema.ts", ".env"]);
        expect(WatchedSourcePaths.ROOT_FOLDER).toBe(".");
    });

    describe("a change that restarts the server", () =>
    {
        test.each([
            ["a module's controller", "modules/Calendar/Interface/Controllers/CalendarController.ts"],
            ["a module's view", "modules/Calendar/Interface/Views/CalendarView.ts"],
            ["a shared base", "shared/Domain/Entity.ts"],
            ["a config file", "config/app.ts"],
            ["a kernel", "bootstrap/HttpKernel.ts"],
            ["a public file", "public/robots.txt"],
            ["a file in public/.well-known", "public/.well-known/security.txt"],
            ["public/.well-known named alone", "public/.well-known"],
            ["a module named resources, which is a module, not browser code", "modules/resources/ResourcesModule.ts"],
            ["a folder named resources deeper in a module", "modules/Calendar/Interface/resources/notes.ts"],
            ["a folder in shared named like browser code, one level down", "shared/Interface/resources/x.ts"],
            ["a folder in public named build, one level down", "public/img/build/logo.png"],
            ["the root's main.ts", "main.ts"],
            ["the root's env.schema.ts", "env.schema.ts"],
            ["the root's .env, the one dot name in the root that counts", ".env"],
            ["a watched folder named alone, made or removed", "modules"],
            ["public named alone", "public"],
        ])("%s", (_label, relativePath) =>
        {
            expect(WatchedSourcePaths.restartsServer(relativePath)).toBe(true);
        });
    });

    describe("a change that does not", () =>
    {
        test.each([
            ["a module's browser code", "modules/Calendar/resources/pages/CalendarIndex.vue"],
            ["a module's browser-code folder named alone", "modules/Calendar/resources"],
            ["the shared browser code", "shared/resources/main.ts"],
            ["the shared browser-code folder named alone", "shared/resources"],
            ["a front-end build file", "public/build/assets/main-4f2a9c.js"],
            ["the build's manifest", "public/build/.vite/manifest.json"],
            ["the build folder named alone", "public/build"],
            ["an editor's swap file", "modules/Calendar/Domain/.Event.ts.swp"],
            ["an editor's backup file", "modules/Calendar/Domain/Event.ts~"],
            ["a file in a hidden folder", "modules/Calendar/.cache/data.ts"],
            ["a file manager's folder details", "shared/.DS_Store"],
            ["a dot file inside public/.well-known", "public/.well-known/.hidden"],
            ["a .well-known folder anywhere but directly in public", "public/assets/.well-known/x.txt"],
            ["a backup of main.ts in the root", "main.ts~"],
            ["another dot file in the root", ".gitignore"],
            ["another file in the root", "README.md"],
            ["a folder that is not watched", "storage/logs/voltis.log"],
            ["the Vite config", "vite.config.ts"],
            ["node_modules", "node_modules/vite/package.json"],
            ["a watched folder's name in another case", "Modules/Calendar/CalendarModule.ts"],
            ["an empty path", ""],
            ["a path with an empty part", "modules//Calendar.ts"],
            ["a path ending in a slash", "modules/Calendar/"],
            ["a path starting with a slash", "/modules/Calendar.ts"],
            ["a path out of the root", "../modules/Calendar.ts"],
            ["a path through the folder above inside a watched folder", "modules/../main.ts"],
        ])("%s", (_label, relativePath) =>
        {
            expect(WatchedSourcePaths.restartsServer(relativePath)).toBe(false);
        });
    });

    test("isWatchedFolder() names exactly the watched folders", () =>
    {
        expect(WatchedSourcePaths.FOLDERS.every((folderName) => WatchedSourcePaths.isWatchedFolder(folderName))).toBe(true);
        expect(["storage", "resources", "node_modules", ".", "", "Modules"].some((folderName) => WatchedSourcePaths.isWatchedFolder(folderName)))
            .toBe(false);
    });
});
