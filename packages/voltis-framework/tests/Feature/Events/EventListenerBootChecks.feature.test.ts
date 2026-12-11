import { describe, expect, spyOn, test } from "bun:test";
import { UnplaceableRootClassError } from "#voltis/modules/Container/Errors/UnplaceableRootClassError";
import { ListenerRegistrationError } from "#voltis/modules/Events/main";
import { Application } from "#voltis/modules/System/main";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * What a real boot refuses in a module's `events()` wiring, before the
 * server accepts anything: a listener or a subscriber is resolved only
 * when an event is dispatched, so without these checks a wiring error
 * below one would first surface in a request, and a class a production
 * build cannot register only there.
 */

const BOOT_DID_NOT_THROW = Symbol("the boot did not throw");

/** The app with `modules/Broken/BrokenModule.ts` laid over `minimal-app` from the variant named. */
function composeWithBrokenModule(variantFileName: string): Promise<string>
{
    return FeatureFixtureComposer.compose("minimal-app", {
        "modules/Broken/BrokenModule.ts": { copyFrom: FeatureFixtureComposer.overridePath("events", variantFileName) },
    });
}

/** What the boot's graph check says of a class with a parameter no binding answers. */
function unresolvableParameterMessage(className: string): string
{
    return `Class '${className}' (modules/Broken/BrokenModule.ts#${className}) has an unresolvable constructor parameter 'mailer: MailerContract'.`;
}

/** Boots over `applicationRoot`, silencing the deliberate failure's output, and hands back what it threw. */
async function captureBootError(applicationRoot: string): Promise<unknown>
{
    const consoleLogSpy = spyOn(console, "log").mockImplementation(() => undefined);
    const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => undefined);
    const application = new Application({ basePath: applicationRoot });

    FeatureApp.adopt(application, applicationRoot);

    try
    {
        await application.boot();

        return BOOT_DID_NOT_THROW;
    }
    catch (bootError)
    {
        return bootError;
    }
    finally
    {
        consoleErrorSpy.mockRestore();
        consoleLogSpy.mockRestore();
    }
}

describe("what a boot refuses in a module's events() wiring (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("a listener whose contract no module binds fails the boot, naming the listener and the contract", async () => {
        const bootError = await captureBootError(await composeWithBrokenModule("broken-module-unbound-listener.ts"));

        expect(bootError).toBeInstanceOf(Error);
        expect((bootError as Error).message).toContain(unresolvableParameterMessage("MailClosure"));
    });

    test("a subscriber whose contract no module binds fails the boot, naming the subscriber and the contract", async () => {
        const bootError = await captureBootError(await composeWithBrokenModule("broken-module-unbound-subscriber.ts"));

        expect(bootError).toBeInstanceOf(Error);
        expect((bootError as Error).message).toContain(unresolvableParameterMessage("ClosureNotifications"));
    });

    test("a contract bound in a module's boot() comes too late: the check runs before any boot() hook, and fails the boot", async () => {
        const bootError = await captureBootError(await composeWithBrokenModule("broken-module-bound-in-boot.ts"));

        expect(bootError).toBeInstanceOf(Error);
        expect((bootError as Error).message).toContain(unresolvableParameterMessage("MailClosure"));
    });

    test("the same listener boots with its contract bound in register()", async () => {
        const applicationRoot = await FeatureFixtureComposer.compose("minimal-app", {
            "modules/Mailing/MailingModule.ts": { copyFrom: FeatureFixtureComposer.overridePath("events", "listener-module-bound-in-register.ts") },
        });

        expect(await captureBootError(applicationRoot)).toBe(BOOT_DID_NOT_THROW);
    });

    test("a listener its file does not export fails the boot with UnplaceableRootClassError, since a production build would never register it", async () => {
        const bootError = await captureBootError(await composeWithBrokenModule("broken-module-unexported-listener.ts"));

        expect(bootError).toBeInstanceOf(UnplaceableRootClassError);
        expect((bootError as UnplaceableRootClassError).reason).toBe("not-exported");
        expect((bootError as UnplaceableRootClassError).className).toBe("HiddenClosureListener");
    });

    test("an asynchronous events() hook fails the boot, naming its module, since what it registers late would miss the registration window", async () => {
        const bootError = await captureBootError(await composeWithBrokenModule("broken-module-async-events-hook.ts"));

        expect(bootError).toBeInstanceOf(ListenerRegistrationError);
        expect((bootError as ListenerRegistrationError).reason).toBe("async-events-hook");
        expect((bootError as ListenerRegistrationError).message).toContain("modules/Broken/BrokenModule.ts");
        expect((bootError as ListenerRegistrationError).message).toContain("its events() hook returned a promise");
    });
});
