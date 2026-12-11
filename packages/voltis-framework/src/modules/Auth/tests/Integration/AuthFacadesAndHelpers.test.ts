import { describe, expect, test } from "bun:test";

import { Auth } from "#voltis/modules/Auth/Auth";
import { AuthManager } from "#voltis/modules/Auth/AuthManager";
import { EmailVerification } from "#voltis/modules/Auth/EmailVerification";
import { EmailVerifier } from "#voltis/modules/Auth/EmailVerifier";
import { auth } from "#voltis/modules/Auth/Helpers/auth";
import { emailVerification } from "#voltis/modules/Auth/Helpers/emailVerification";
import { magicLinks } from "#voltis/modules/Auth/Helpers/magicLinks";
import { passwords } from "#voltis/modules/Auth/Helpers/passwords";
import { MagicLinkManager } from "#voltis/modules/Auth/MagicLinkManager";
import { MagicLinks } from "#voltis/modules/Auth/MagicLinks";
import { PasswordManager } from "#voltis/modules/Auth/PasswordManager";
import { Passwords } from "#voltis/modules/Auth/Passwords";
import { GlobalServiceNotBoundError } from "#voltis/modules/Container/GlobalSlots/Errors/GlobalServiceNotBoundError";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * The four auth facades and their helper twins, each reaching the very
 * object the container hands a class that injects it: `Auth` and
 * `auth()` the `AuthManager`, `Passwords` and `passwords()` the
 * `PasswordManager`, `EmailVerification` and `emailVerification()` the
 * `EmailVerifier`, and `MagicLinks` and `magicLinks()` the
 * `MagicLinkManager`. Two objects behind one service would hold two
 * declarations of the users table, so a facade call and an injected call
 * could read users through different tables. Each facade also delegates
 * per call, so a facade bound again reaches the new object, and fails
 * loud, naming itself, before the module has booted.
 */

AuthTestWiring.installIsolation();

/** The container's own instance of a service the Auth module registers. */
async function resolved<ServiceType>(wiring: AuthTestWiring, serviceClass: unknown): Promise<ServiceType>
{
    // The container only uses each class as a lookup token, as the module's own registration does.
    return await wiring.container.resolve(serviceClass as ServiceConstructor<ServiceType>);
}

describe("the auth facades and helpers — one object behind each", () =>
{
    test("Auth.current(), auth() and an injected AuthManager are one object, the one the module built", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const injected = await resolved<AuthManager>(wiring, AuthManager);

        expect(Auth.current()).toBe(injected);
        expect(auth()).toBe(injected);
        expect(injected).toBe(wiring.auth);
        expect(injected).toBeInstanceOf(AuthManager);
    });

    test("Passwords.current(), passwords() and an injected PasswordManager are one object", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const injected = await resolved<PasswordManager>(wiring, PasswordManager);

        expect(Passwords.current()).toBe(injected);
        expect(passwords()).toBe(injected);
        expect(injected).toBeInstanceOf(PasswordManager);
    });

    test("EmailVerification.current(), emailVerification() and an injected EmailVerifier are one object", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const injected = await resolved<EmailVerifier>(wiring, EmailVerifier);

        expect(EmailVerification.current()).toBe(injected);
        expect(emailVerification()).toBe(injected);
        expect(injected).toBeInstanceOf(EmailVerifier);
    });

    test("MagicLinks.current(), magicLinks() and an injected MagicLinkManager are one object", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const injected = await resolved<MagicLinkManager>(wiring, MagicLinkManager);

        expect(MagicLinks.current()).toBe(injected);
        expect(magicLinks()).toBe(injected);
        expect(injected).toBeInstanceOf(MagicLinkManager);
    });

    test("each service is a singleton: two resolutions hand back one object", async () =>
    {
        const wiring = await AuthTestWiring.create();

        for (const serviceClass of [AuthManager, PasswordManager, EmailVerifier, MagicLinkManager])
        {
            expect(await resolved(wiring, serviceClass)).toBe(await resolved(wiring, serviceClass));
        }
    });

    test("the facade and the injected manager read users through one declaration: a user found by one is found by the other", async () =>
    {
        const wiring = await AuthTestWiring.create({ heldUsers: [TestUsersTable.heldRow()] });
        const injected = await resolved<AuthManager>(wiring, AuthManager);

        expect(TestUsersTable.rowOf(await Auth.findUser(1)).email).toBe("ada@example.test");
        expect(TestUsersTable.rowOf(await injected.findUser(1)).email).toBe("ada@example.test");
    });
});

describe("the auth facades and helpers — bound per call", () =>
{
    test("each facade bound to another object reaches it on its next call, and so does its helper, which shares the slot", async () =>
    {
        const wiring = await AuthTestWiring.create();
        const otherAuth = Object.create(AuthManager.prototype) as AuthManager;
        const otherPasswords = Object.create(PasswordManager.prototype) as PasswordManager;
        const otherVerifier = Object.create(EmailVerifier.prototype) as EmailVerifier;
        const otherMagicLinks = Object.create(MagicLinkManager.prototype) as MagicLinkManager;

        Auth.bind(otherAuth);
        Passwords.bind(otherPasswords);
        EmailVerification.bind(otherVerifier);
        MagicLinks.bind(otherMagicLinks);

        expect([Auth.current(), auth()]).toEqual([otherAuth, otherAuth]);
        expect([Passwords.current(), passwords()]).toEqual([otherPasswords, otherPasswords]);
        expect([EmailVerification.current(), emailVerification()]).toEqual([otherVerifier, otherVerifier]);
        expect([MagicLinks.current(), magicLinks()]).toEqual([otherMagicLinks, otherMagicLinks]);
        expect(Auth.current()).not.toBe(wiring.auth);
    });

    test("a facade call delegates to the bound manager at the call, so a stub bound after boot is what answers", async () =>
    {
        await AuthTestWiring.create();

        const stub = Object.create(AuthManager.prototype) as AuthManager;

        Object.defineProperty(stub, "findUserByEmail", { value: async (): Promise<null> => null });
        Auth.bind(stub);

        expect(await Auth.findUserByEmail("ada@example.test")).toBeNull();
    });
});

describe("the auth facades and helpers — before the module has booted", () =>
{
    test.each([
        ["Auth", "Auth.* / AuthManager", (): unknown => Auth.current()],
        ["auth()", "Auth.* / AuthManager", (): unknown => auth()],
        ["Passwords", "Passwords.* / PasswordManager", (): unknown => Passwords.current()],
        ["passwords()", "Passwords.* / PasswordManager", (): unknown => passwords()],
        ["EmailVerification", "EmailVerification.*", (): unknown => EmailVerification.current()],
        ["emailVerification()", "EmailVerification.*", (): unknown => emailVerification()],
        ["MagicLinks", "MagicLinks.*", (): unknown => MagicLinks.current()],
        ["magicLinks()", "MagicLinks.*", (): unknown => magicLinks()],
    ])("%s throws GlobalServiceNotBoundError naming itself, never a guess at a manager", (_label, serviceLabel, reach) =>
    {
        resetFrameworkGlobals();

        const refusal = FailureCapture.thrown(reach, GlobalServiceNotBoundError);

        expect(refusal.message).toStartWith(serviceLabel);
        expect(refusal.message).toContain("before the Auth module finished its boot");
    });
});
