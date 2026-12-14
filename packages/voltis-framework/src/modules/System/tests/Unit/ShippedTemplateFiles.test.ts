import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join as joinPath, resolve as resolvePath } from "node:path";

/**
 * Drift guard over the real shipped template: what a new app's `public/`
 * holds, and the scripts the docs tell its developer to run.
 *
 * Everything in `public/` is served to anyone who asks for it by name,
 * so the template ships only the files a site serves, and nothing that
 * describes the project (a `README.md`, say) or holds its code. The list
 * is pinned whole: a file added there is a file every new app serves,
 * and the guard makes that a decision.
 *
 * `bun run dev`, `bun run build`, `bun run start`,
 * `bun run typecheck:server` and `bun run typecheck:resources` are named
 * by the docs and run by this repository's gates against the example
 * app, so both apps' `package.json` files carry them, with the same
 * commands, and both declare `typescript`, which `typecheck:server`
 * runs. `start` runs the build, so a production server runs what
 * `build` made.
 */

const REPOSITORY_ROOT = resolvePath(new URL("../../../../../../../", import.meta.url).pathname);
const TEMPLATE_ROOT = joinPath(REPOSITORY_ROOT, "packages/create-voltis/template");

const SHIPPED_APPLICATIONS: string[] = [
    "packages/create-voltis/template",
    "apps/example-app",
];

/** Every file under `folder`, as a path relative to it, in order. */
function filesUnder(folder: string, relativeFolder: string = ""): readonly string[]
{
    return readdirSync(joinPath(folder, relativeFolder), { withFileTypes: true }).flatMap((entry) =>
    {
        const relativePath = relativeFolder === "" ? entry.name : `${relativeFolder}/${entry.name}`;

        return entry.isDirectory() ? filesUnder(folder, relativePath) : [relativePath];
    }).sort();
}

/** The scripts of a shipped application's `package.json`. */
function scriptsOf(applicationPath: string): Readonly<Record<string, string>>
{
    const packageJson = JSON.parse(readFileSync(joinPath(REPOSITORY_ROOT, applicationPath, "package.json"), "utf-8")) as { readonly scripts?: Readonly<Record<string, string>> };

    return packageJson.scripts ?? {};
}

/** The development dependencies of a shipped application's `package.json`. */
function devDependenciesOf(applicationPath: string): Readonly<Record<string, string>>
{
    const packageJson = JSON.parse(readFileSync(joinPath(REPOSITORY_ROOT, applicationPath, "package.json"), "utf-8")) as { readonly devDependencies?: Readonly<Record<string, string>> };

    return packageJson.devDependencies ?? {};
}

describe("the shipped template's files", () =>
{
    test("its public/ holds the favicon and nothing else: no README, no dotfile, no source file", () =>
    {
        const publicFiles = filesUnder(joinPath(TEMPLATE_ROOT, "public"));

        expect(publicFiles).toEqual(["favicon.ico"]);
        expect(publicFiles.filter((path) => /readme/iu.test(path) || path.split("/").some((segment) => segment.startsWith(".")))).toEqual([]);
    });

    test.each(SHIPPED_APPLICATIONS)("%s's package.json runs bun voltis dev as dev, the minified build as build, that build as start, the server's type-check as typecheck:server and the front end's as typecheck:resources", (applicationPath) =>
    {
        const scripts = scriptsOf(applicationPath);

        expect(scripts["dev"]).toBe("bun voltis dev");
        expect(scripts["build"]).toBe("bun voltis build --minify");
        expect(scripts["start"]).toBe("bun dist/main.compiled.js");
        expect(scripts["typecheck:server"]).toBe("tsc --noEmit -p tsconfig.server.json");
        expect(scripts["typecheck:resources"]).toBe("bun --bun vue-tsc --noEmit -p tsconfig.resources.json");
    });

    test.each(SHIPPED_APPLICATIONS)("%s declares typescript itself, so its typecheck:server script runs the app's own tsc", (applicationPath) =>
    {
        // A script finds only the commands of the packages its own package.json
        // declares, so tsc must be one of the app's dependencies, not only the framework's.
        expect(Object.keys(devDependenciesOf(applicationPath))).toContain("typescript");
    });
});
