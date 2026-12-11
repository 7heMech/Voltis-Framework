import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { AuthConfigShape } from "#voltis/modules/Auth/Config/AuthConfig";
import { AuthConfigValidator } from "#voltis/modules/Auth/Internal/AuthConfigValidator";
import { LocalPathRule } from "#voltis/modules/Auth/Internal/LocalPathRule";

/**
 * Drift guard over both shipped apps: the addresses of the auth pages
 * are written once, in the Users module's `users.pages.ts`, which the
 * server's page routes and the Vue router read, and `config/auth.ts`
 * reads each of its `pages` from there. A page written out by hand in
 * the config could drift from the page the router serves, and the
 * framework would then send a browser, or put in an email, an address
 * that opens nothing. The files are read as text, since a config file
 * only loads inside a booted app.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

const SHIPPED_APPS = [
    ["the template", "packages/create-voltis/template"],
    ["the example app", "apps/example-app"],
] as const;

const AUTH_PAGE_NAMES: readonly (keyof AuthConfigShape["pages"])[] = [
    "signIn",
    "home",
    "verifyEmail",
    "resetPassword",
    "setPassword",
    "magicLink",
];

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

/** What `config/auth.ts` writes for each page, by the page's name: the text after `<name>: `. */
function writtenPagesOf(applicationPath: string): ReadonlyMap<string, string>
{
    const configText = readShippedFile(`${applicationPath}/config/auth.ts`);
    const pagesBlock = /\n {4}pages: \{\n([\s\S]*?)\n {4}\},\n/u.exec(configText)?.[1];

    if (pagesBlock === undefined)
    {
        throw new Error(`${applicationPath}/config/auth.ts has no pages block.`);
    }

    return new Map([...pagesBlock.matchAll(/^ {8}(\w+): ([^\n]+),$/gmu)].map((match) => [match[1] as string, match[2] as string]));
}

/** The addresses `users.pages.ts` holds, by name, read from its `name: '/path'` lines. */
function usersPagesOf(applicationPath: string): ReadonlyMap<string, string>
{
    const pagesText = readShippedFile(`${applicationPath}/modules/Users/Interface/Routes/users.pages.ts`);

    return new Map([...pagesText.matchAll(/^ {4}(\w+): '([^']*)',$/gmu)].map((match) => [match[1] as string, match[2] as string]));
}

/** The address each auth page resolves to in an app, as its config hands it to the framework. */
function resolvedAuthPagesOf(applicationPath: string): Record<string, string>
{
    const usersPages = usersPagesOf(applicationPath);
    const resolved: Record<string, string> = {};

    for (const [pageName, writtenValue] of writtenPagesOf(applicationPath))
    {
        const readFromUsersPages = /^usersPages\.(\w+)$/u.exec(writtenValue);
        const literal = /^'([^']*)'$/u.exec(writtenValue);

        resolved[pageName] = readFromUsersPages?.[1] === undefined
            ? literal?.[1] ?? writtenValue
            : usersPages.get(readFromUsersPages[1]) ?? `missing usersPages.${readFromUsersPages[1]}`;
    }

    return resolved;
}

describe("the auth pages of both shipped apps", () =>
{
    test.each(SHIPPED_APPS)("%s's config/auth.ts names every auth page and nothing else", (_label, applicationPath) =>
    {
        expect([...writtenPagesOf(applicationPath).keys()]).toEqual([...AUTH_PAGE_NAMES]);
    });

    test.each(SHIPPED_APPS.flatMap(([label, applicationPath]) => AUTH_PAGE_NAMES
        .filter((pageName) => (applicationPath === SHIPPED_APPS[0][1] && pageName === "magicLink") === false)
        .map((pageName) => [label, pageName, applicationPath] as const)))("%s reads its %s page from usersPages, under the same name", (_label, pageName, applicationPath) =>
    {
        expect(writtenPagesOf(applicationPath).get(pageName)).toBe(`usersPages.${pageName}`);
        expect(usersPagesOf(applicationPath).has(pageName)).toBe(true);
    });

    test("the template writes its magic link page out, as the one page the kit has no route for, and it is a path inside the app", () =>
    {
        const templatePath = SHIPPED_APPS[0][1];

        expect(writtenPagesOf(templatePath).get("magicLink")).toBe("'/sign-in/link'");
        expect(usersPagesOf(templatePath).has("magicLink")).toBe(false);
        expect(LocalPathRule.accepts(resolvedAuthPagesOf(templatePath)["magicLink"])).toBe(true);
    });

    test.each(SHIPPED_APPS)("%s's pages, as its config resolves them, pass the check made at boot", (_label, applicationPath) =>
    {
        const pages = resolvedAuthPagesOf(applicationPath);

        expect(() => AuthConfigValidator.validate({ pages: pages } as unknown as AuthConfigShape)).not.toThrow();
    });

    test("the scan of users.pages.ts reads a page for every name it holds, so the cases above do not pass on an empty read", () =>
    {
        for (const [, applicationPath] of SHIPPED_APPS)
        {
            expect(usersPagesOf(applicationPath).size).toBeGreaterThanOrEqual(8);
        }
    });
});
