import { describe, expect, test } from "bun:test";

import { Auth } from "#voltis/modules/Auth/Auth";
import { EmailVerification } from "#voltis/modules/Auth/EmailVerification";
import { AuthPruneOutcome } from "#voltis/modules/Auth/Enums/AuthPruneOutcome";
import { AuthAlreadyConfiguredError } from "#voltis/modules/Auth/Errors/AuthAlreadyConfiguredError";
import { AuthConfiguredTooLateError } from "#voltis/modules/Auth/Errors/AuthConfiguredTooLateError";
import { AuthMailClassError } from "#voltis/modules/Auth/Errors/AuthMailClassError";
import { AuthNotConfiguredError } from "#voltis/modules/Auth/Errors/AuthNotConfiguredError";
import { AuthUsersTableError } from "#voltis/modules/Auth/Errors/AuthUsersTableError";
import { InvalidAuthOptionError } from "#voltis/modules/Auth/Errors/InvalidAuthOptionError";
import { AuthTokenPruner } from "#voltis/modules/Auth/Internal/AuthTokenPruner";
import { MagicLinks } from "#voltis/modules/Auth/MagicLinks";
import { Passwords } from "#voltis/modules/Auth/Passwords";
import type { AuthDeclaration } from "#voltis/modules/Auth/Types/AuthDeclaration";
import { userColumns } from "#voltis/modules/Auth/Schema/Helpers/userColumns";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { AccountsMagicLinkMail } from "#voltis/modules/Auth/tests/fixtures/auth-app/modules/Accounts/Application/Mail/AccountsMagicLinkMail";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { AuthTestWiring } from "#voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * `Auth.configure()`, the call by which an app names its users table,
 * its auth mail classes and its rule for who may sign in as another
 * user. It is made once, in the `boot()` of the module that declares the
 * table: a second call, or one made once every module has booted, would
 * change the table every user is read from while requests are served. A
 * declaration it refuses must leave nothing behind, so a half-taken
 * table can never be read. And in an app that never calls it, every
 * other call refuses with `AuthNotConfiguredError`, naming the call to
 * add, while the prune does nothing and ends with no error.
 */

AuthTestWiring.installIsolation();

/** The declaration the wiring makes when a case leaves it to make: the test table, the fixture's mail classes. */
function goodDeclaration(): AuthDeclaration
{
    return {
        users: TestUsersTable.forAuthConfigure(TestUsersTable.bigint),
        mail: AuthTestWiring.FIXTURE_MAIL_CLASSES,
    };
}

/** A wiring whose app has not called `Auth.configure()` yet. */
async function unconfiguredWiring(): Promise<AuthTestWiring>
{
    return await AuthTestWiring.create({ configuresAuth: false });
}

/** Whether `Auth` now reads through a users table: `findUser()` answers in place of refusing. */
async function readsUsers(): Promise<boolean>
{
    const outcome = await Auth.findUser(1).then(() => "answered", (refusal: unknown) => refusal);

    if (outcome instanceof AuthNotConfiguredError)
    {
        return false;
    }

    if (outcome === "answered")
    {
        return true;
    }

    throw outcome;
}

describe("Auth.configure() — once, while the modules boot", () =>
{
    test("a first call takes the table, so Auth reads users through it", async () =>
    {
        await unconfiguredWiring();

        expect(await readsUsers()).toBe(false);

        Auth.configure(goodDeclaration());

        expect(await readsUsers()).toBe(true);
    });

    test("a second call is refused with AuthAlreadyConfiguredError, and the first table stays", async () =>
    {
        await AuthTestWiring.create();

        const refusal = FailureCapture.thrown(() => Auth.configure(goodDeclaration()), AuthAlreadyConfiguredError);

        expect(refusal.message).toContain("Auth.configure() was called a second time.");
        expect(await readsUsers()).toBe(true);
    });

    test("a second call is refused before its declaration is judged, so even a good one cannot replace the table", async () =>
    {
        await AuthTestWiring.create();

        expect(() => Auth.configure({ users: TestUsersTable.forAuthConfigure(TestUsersTable.uuid) })).toThrow(AuthAlreadyConfiguredError);
    });

    test("a first call made once every module has booted is refused with AuthConfiguredTooLateError, and nothing is taken", async () =>
    {
        const wiring = await unconfiguredWiring();

        wiring.auth.closeConfiguration();

        const refusal = FailureCapture.thrown(() => Auth.configure(goodDeclaration()), AuthConfiguredTooLateError);

        expect(refusal.message).toContain("Auth.configure() was called after every module had booted.");
        expect(await readsUsers()).toBe(false);
    });

    test("a second call made once every module has booted is refused as a second call", async () =>
    {
        const wiring = await AuthTestWiring.create();

        wiring.auth.closeConfiguration();

        expect(() => Auth.configure(goodDeclaration())).toThrow(AuthAlreadyConfiguredError);
    });

    test("a call made from a request, once every module has booted, is refused as too late", async () =>
    {
        const wiring = await AuthTestWiring.create({ configuresAuth: false, sessions: null });
        let refusal: unknown = null;

        wiring.harness.plainRoute("GET", "/configure", (context: RouteContext): HttpResponse =>
        {
            refusal = FailureCapture.thrown(() => Auth.configure(goodDeclaration()));

            return context.response.noContent();
        });
        wiring.auth.closeConfiguration();

        await wiring.harness.send("/configure");

        expect(refusal).toBeInstanceOf(AuthConfiguredTooLateError);
        expect(await readsUsers()).toBe(false);
    });
});

describe("Auth.configure() — a declaration it refuses leaves nothing behind", () =>
{
    test.each([
        ["null", null],
        ["the table itself, not an object naming it", TestUsersTable.bigint],
        ["text", "users"],
    ])("a declaration that is %s is refused as no users table", async (_label, declaration) =>
    {
        await unconfiguredWiring();

        const refusal = FailureCapture.thrown(() => Auth.configure(declaration as unknown as AuthDeclaration), AuthUsersTableError);

        expect(refusal.columnName).toBeNull();
        expect(await readsUsers()).toBe(false);
    });

    test("a table lacking a framework column is refused, naming it, and is not taken", async () =>
    {
        await unconfiguredWiring();

        const columnsWithoutStamp: Record<string, unknown> = { ...userColumns(), firstName: text() };

        delete columnsWithoutStamp["sessionsInvalidatedStamp"];

        const lacksStamp = (table as unknown as (name: string, columns: Record<string, unknown>) => unknown)("users", columnsWithoutStamp);
        const refusal = FailureCapture.thrown(() => Auth.configure({ users: lacksStamp } as unknown as AuthDeclaration), AuthUsersTableError);

        expect(refusal.columnName).toBe("sessionsInvalidatedStamp");
        expect(await readsUsers()).toBe(false);
    });

    test("a uuid table in an app whose sessions keep bigint ids is refused, naming the key, and is not taken", async () =>
    {
        await unconfiguredWiring();

        const refusal = FailureCapture.thrown(() => Auth.configure({ users: TestUsersTable.forAuthConfigure(TestUsersTable.uuid) }), AuthUsersTableError);

        expect(refusal.columnName).toBe("id");
        expect(await readsUsers()).toBe(false);
    });

    test("a good table with a mail class on the wrong base is refused by the mail key, and the table is not kept either", async () =>
    {
        await unconfiguredWiring();

        const refusal = FailureCapture.thrown(
            () => Auth.configure({ ...goodDeclaration(), mail: { passwordReset: AccountsMagicLinkMail } } as unknown as AuthDeclaration),
            AuthMailClassError
        );

        expect(refusal.declarationKey).toBe("passwordReset");
        expect(await readsUsers()).toBe(false);
    });

    test("a good table with a rule that is not a function is refused, naming the option, and the table is not kept", async () =>
    {
        await unconfiguredWiring();

        const refusal = FailureCapture.thrown(
            () => Auth.configure({ ...goodDeclaration(), allowImpersonationWhen: true } as unknown as AuthDeclaration),
            InvalidAuthOptionError
        );

        expect([refusal.call, refusal.optionName]).toEqual(["Auth.configure()", "allowImpersonationWhen"]);
        expect(await readsUsers()).toBe(false);
    });

    test.each([
        ["a table lacking a column", { users: { $definition: { name: "users", columns: [], hasColumn: (): boolean => false } } }],
        ["a mail class on the wrong base", { ...goodDeclaration(), mail: { passwordReset: AccountsMagicLinkMail } }],
        ["a rule that is not a function", { ...goodDeclaration(), allowImpersonationWhen: "admins" }],
    ])("after a declaration refused for %s, a good one is taken: the refused call left nothing that counts as configured", async (_label, refusedDeclaration) =>
    {
        await unconfiguredWiring();

        expect(() => Auth.configure(refusedDeclaration as unknown as AuthDeclaration)).toThrow();

        Auth.configure(goodDeclaration());

        expect(await readsUsers()).toBe(true);
    });
});

describe("an app that never called Auth.configure()", () =>
{
    const USER = TestUsersTable.appBuiltUser({ id: 1, email: "ada@example.test" });

    test.each([
        ["Auth.createUser()", async () => await Auth.createUser(TestUsersTable.newUser({ email: "ada@example.test", firstName: "Ada" }))],
        ["Auth.deleteUser()", async () => await Auth.deleteUser(1)],
        ["Auth.changeEmail()", async () => await Auth.changeEmail(1, "ada.new@example.test")],
        ["Auth.findUser()", async () => await Auth.findUser(1)],
        ["Auth.findUserOrFail()", async () => await Auth.findUserOrFail(1)],
        ["Auth.findUserByEmail()", async () => await Auth.findUserByEmail("ada@example.test")],
        ["Passwords.sendResetLink()", async () => await Passwords.sendResetLink("ada@example.test")],
        ["Passwords.sendFirstPasswordLink()", async () => await Passwords.sendFirstPasswordLink(1)],
        ["Passwords.reset()", async () => await Passwords.reset({ token: "t".repeat(43), password: "a new password" })],
        ["Passwords.set()", async () => await Passwords.set(1, "a new password")],
        ["Passwords.verify()", async () => await Passwords.verify(1, "a password")],
        ["MagicLinks.send()", async () => await MagicLinks.send("ada@example.test")],
        ["EmailVerification.send()", async () => await EmailVerification.send(USER)],
        ["EmailVerification.codeStatus()", async () => await EmailVerification.codeStatus(USER)],
        ["EmailVerification.verify()", async () => await EmailVerification.verify(USER, "K7QM-4XTP")],
    ])("%s is refused with AuthNotConfiguredError naming itself and the call to add, and sends no statement", async (callName, call) =>
    {
        const wiring = await unconfiguredWiring();
        const refusal = await FailureCapture.rejection(call, AuthNotConfiguredError);

        expect(refusal.usedBy).toBe(callName);
        expect(refusal.message).toContain("Call Auth.configure({ users }) once, in the boot() of the module that declares the users table.");
        expect(wiring.database.statements()).toEqual([]);
    });

    test("a command's first use of auth, made outside any request, is refused the same way", async () =>
    {
        await unconfiguredWiring();

        const refusal = await FailureCapture.rejection(async () => await Auth.findUserByEmail("ada@example.test"), AuthNotConfiguredError);

        expect(refusal.message).toStartWith("Auth.findUserByEmail() needs the app's users table, and Auth.configure() was never called.");
    });

    test("Auth.installationStatus() still answers, naming the call to make as what is missing first", async () =>
    {
        await unconfiguredWiring();

        const status = await Auth.installationStatus();

        expect(status.installed).toBe(false);
        expect(status.installed === false ? status.missing[0]?.gap : null).toBe("auth-not-configured");
    });

    test("the prune that auth:prune and the hourly job run says nothing is configured, deletes nothing, and throws nothing", async () =>
    {
        const wiring = await unconfiguredWiring();
        const pruner = await wiring.container.resolve(AuthTokenPruner as unknown as ServiceConstructor<AuthTokenPruner>);

        expect(await pruner.prune()).toEqual({ outcome: AuthPruneOutcome.NotConfigured });
        expect(wiring.database.statements()).toEqual([]);
    });
});
