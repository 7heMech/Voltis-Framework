import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Drift guard over both shipped apps' `users.routes.ts`, read as text:
 * two of the kit's security rules live in how its routes are written,
 * not in framework code. Every route whose controller uses a link's
 * token is a `POST`, so a mail scanner that opens a link does nothing:
 * the page the link opens posts the token. And the set-up route, which
 * names tables, columns and commands, is registered only outside
 * production. The controllers are read too, so a new route that uses a
 * token is found by what its action calls, not by a list kept here.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

const SHIPPED_APPS = [
    ["the template", "packages/create-voltis/template"],
    ["the example app", "apps/example-app"],
] as const;

/** The calls that use a link's token, the one thing a mailed link carries. */
const TOKEN_USING_CALLS: readonly RegExp[] = [
    /\bPasswords\.reset\(/u,
    /\bpasswords\(\)\.reset\(/u,
    /\.authenticateWithMagicLink\(/u,
    /\bMagicLinks\.useLink\(/u,
];

/** One route a routes file registers, as written on its first line. */
type WrittenRoute = {
    readonly method: string;
    readonly path: string;
    readonly action: string;
};

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

function routesTextOf(applicationPath: string): string
{
    return readShippedFile(`${applicationPath}/modules/Users/Interface/Routes/users.routes.ts`);
}

/** Every route the file registers on the router or a group, with a controller action as its handler. */
function writtenRoutesOf(routesText: string): readonly WrittenRoute[]
{
    return [...routesText.matchAll(/\b(?:router|group)\.(get|post|put|patch|delete|options|any|match)\(\s*([^,]+),\s*(\w+\.\w+)\s*\)/gu)]
        .map((match) => ({ method: match[1] as string, path: (match[2] as string).trim(), action: match[3] as string }));
}

/**
 * Every controller action of the app's Users module whose body makes a
 * call that uses a link's token, as `Controller.action`, read by
 * splitting each controller file at its public methods.
 */
function tokenUsingActionsOf(applicationPath: string): readonly string[]
{
    const controllersPath = `${applicationPath}/modules/Users/Interface/Controllers`;
    const controllerFiles = readdirSync(fileURLToPath(new URL(controllersPath, repositoryRoot))).filter((fileName) => fileName.endsWith(".ts"));

    return controllerFiles.flatMap((fileName) =>
    {
        const controllerName = fileName.slice(0, -".ts".length);
        const methodChunks = readShippedFile(`${controllersPath}/${fileName}`).split(/\n {4}public (?:async )?(?=\w+\()/u).slice(1);

        return methodChunks
            .filter((chunk) => TOKEN_USING_CALLS.some((call) => call.test(chunk)))
            .map((chunk) => `${controllerName}.${(/^(\w+)\(/u.exec(chunk) as RegExpExecArray)[1] as string}`);
    });
}

describe("the shipped kit's routes — a link does nothing by being opened", () =>
{
    test.each(SHIPPED_APPS)("%s has controller actions that use a link's token, so the cases below check routes and not an empty list", (_label, applicationPath) =>
    {
        expect(tokenUsingActionsOf(applicationPath)).toContain("PasswordResetController.reset");
    });

    test("the example app's magic link sign-in is found among them, by the call its action makes", () =>
    {
        expect(tokenUsingActionsOf(SHIPPED_APPS[1][1])).toContain("MagicLinkController.signIn");
    });

    test.each(SHIPPED_APPS)("in %s, every route to an action that uses a link's token is a POST", (_label, applicationPath) =>
    {
        const tokenUsingActions = tokenUsingActionsOf(applicationPath);
        const routesToThem = writtenRoutesOf(routesTextOf(applicationPath)).filter((route) => tokenUsingActions.includes(route.action));

        expect(routesToThem.length).toBe(tokenUsingActions.length);
        expect(routesToThem.filter((route) => route.method !== "post")).toEqual([]);
    });

    test.each(SHIPPED_APPS)("in %s, the page a link opens is a GET that only answers with the app's shell", (_label, applicationPath) =>
    {
        const pageRoutes = writtenRoutesOf(routesTextOf(applicationPath))
            .filter((route) => ["usersPages.resetPassword", "usersPages.setPassword", "usersPages.magicLink"].includes(route.path));

        expect(pageRoutes.length).toBeGreaterThanOrEqual(2);
        expect(pageRoutes.filter((route) => route.method !== "get" || route.action !== "AppShellController.show")).toEqual([]);
    });
});

describe("the shipped kit's routes — the set-up route outside production only", () =>
{
    test.each(SHIPPED_APPS)("in %s, the set-up route is registered once, inside the block that runs only outside production", (_label, applicationPath) =>
    {
        const routesText = routesTextOf(applicationPath);
        const guardedBlock = /if \(config\.getOrFail<string>\('app\.environment'\) !== ApplicationEnvironment\.PRODUCTION\)\n {4}\{\n([\s\S]*?)\n {4}\}/u.exec(routesText);

        expect(guardedBlock?.[1]).toContain("router.get('/data/users/setup', UserController.setup)");
        expect(writtenRoutesOf(routesText).filter((route) => route.action === "UserController.setup")).toHaveLength(1);
    });

    test.each(SHIPPED_APPS)("in %s, the block holds the set-up route and no other route", (_label, applicationPath) =>
    {
        const routesText = routesTextOf(applicationPath);
        const guardedBlock = /!== ApplicationEnvironment\.PRODUCTION\)\n {4}\{\n([\s\S]*?)\n {4}\}/u.exec(routesText)?.[1] ?? "";

        expect(writtenRoutesOf(guardedBlock).map((route) => route.action)).toEqual(["UserController.setup"]);
    });
});
