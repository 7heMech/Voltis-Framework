import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { relative as relativePath } from "node:path";

import { AuthLiveApp } from "@voltis/modules/Testing/Internal/Auth/AuthLiveApp";
import { SignInProbeApp } from "@voltis/modules/Testing/Internal/Auth/SignInProbeApp";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import type { SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * What the sign-in live suites read of the app `SignInProbeApp` serves,
 * checked here with no server: serving it is exercised by those suites. A module
 * file left out of the files it composes in would leave a route missing
 * from every live app, and a refused `/whoami` read as an answer would
 * let a case that expects a guest pass on a request that never reached
 * the route.
 */

/** Every file under the `SignInProbe` module's committed directory, as a path from the fixture's `overrides/`. */
function committedModuleFiles(): string[]
{
    const overridesRoot = LiveApp.overridePath("", AuthLiveApp.OVERRIDES_BASE);
    const moduleRoot = LiveApp.overridePath("modules/SignInProbe", AuthLiveApp.OVERRIDES_BASE);

    return readdirSync(moduleRoot, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relativePath(overridesRoot, `${entry.parentPath}/${entry.name}`))
        .toSorted();
}

/** An answer of `status` with `body`. */
function answer(status: number, body: string): SessionLiveAnswer
{
    return { status: status, headers: new Headers(), setCookies: [], body: body };
}

describe("SignInProbeApp", () =>
{
    test("it composes in every file of the SignInProbe module the auth live fixture commits, and no other", () =>
    {
        expect([...SignInProbeApp.OVERRIDE_PATHS].toSorted()).toEqual(committedModuleFiles());
        expect(Object.keys(SignInProbeApp.OVERRIDES).toSorted()).toEqual(committedModuleFiles());
    });

    test("whoAmIOf() reads who a /whoami answer says the request acted as, a guest included", () =>
    {
        const guest = { userId: null, email: null, isAuthenticated: false, isImpersonating: false, impersonatorEmail: null };

        expect(SignInProbeApp.whoAmIOf(answer(200, JSON.stringify(guest)))).toEqual(guest);
    });

    test.each([
        { label: "a refusal", status: 401, body: JSON.stringify({ code: "unauthorised" }) },
        { label: "another route's answer", status: 200, body: JSON.stringify({ user: null }) },
        { label: "an answer with no body", status: 200, body: "null" },
    ])("whoAmIOf() fails loud for $label, naming its status and body, so a request that never reached /whoami is never read as a guest", ({ status, body }) =>
    {
        expect(() => SignInProbeApp.whoAmIOf(answer(status, body))).toThrow(`a /whoami answer was expected, and this one is ${status}: ${body}`);
    });
});
