import { beforeAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { InvalidMailClassReason } from "#voltis/modules/Mail/Enums/InvalidMailClassReason";
import { InvalidMailClassError } from "#voltis/modules/Mail/Errors/InvalidMailClassError";
import { MailClassGuard } from "#voltis/modules/Mail/MailClassGuard";
import { MailMessage } from "#voltis/modules/Mail/MailMessage";
import { ScannedFixtureTree } from "#voltis/modules/Testing/Internal/Container/ScannedFixtureTree";
import { GuardPlacedMail } from "../fixtures/mail-classes-app/modules/GuardCases/Application/Mail/GuardPlacedMail";
import { GuardTwinMail } from "../fixtures/mail-classes-app/modules/GuardCases/Application/Mail/GuardTwinMail";
import { GuardTwinMail as SecondGuardTwinMail } from "../fixtures/mail-classes-app/modules/GuardCases/Application/Mail/Twins/GuardTwinMail";
import { unexportedMailClass } from "../fixtures/mail-classes-app/modules/Greetings/Application/Mail/UnexportedMailHolder";
import { GreetingWording } from "../fixtures/mail-classes-app/modules/Greetings/Application/Services/GreetingWording";

/**
 * The checks a class passes before it is built and sent as a mail. A
 * built app finds a class by its key alone, and development is more
 * forgiving, so a mail class that passed in development and failed in a
 * build would be found out only in production. These cases pin that the
 * stricter rule is applied everywhere, each refusal by its own reason.
 * `requirePlaced()`, the part of the check that loads nothing, is what
 * the server runs as it starts, over the auth mail classes an app named,
 * so each reason it refuses is pinned on its own too.
 */

const MAIL_CLASSES_APP_PATH: string = fileURLToPath(new URL("../fixtures/mail-classes-app", import.meta.url));

let mailClassesTree: ScannedFixtureTree;

/** A mail class declared here, in a file the tree's scan never reads. */
class DeclaredOutsideTheTreeMail extends MailMessage<{ readonly notice: string }>
{
    public override subject(): string
    {
        return "Declared outside the tree";
    }
}

/**
 * A mail class declared here and given the name of one the scan did
 * find. Development places a class by its name, so this one would be
 * placed under the scanned class's key, and a queue worker given that
 * key would build the scanned class in its place.
 */
class ImpostorOfPlacedMail extends MailMessage<{ readonly notice: string }>
{
    public override subject(): string
    {
        return "An impostor";
    }
}

Object.defineProperty(ImpostorOfPlacedMail, "name", { value: "GuardPlacedMail" });

/** A fresh container over the scanned tree, finding a class by its name, as development does. */
function developmentContainer(): ServiceContainer
{
    return mailClassesTree.createContainer();
}

/**
 * A fresh container over the scanned tree that finds a class by its
 * identity alone, as a production build does, holding only the classes
 * given.
 */
function builtContainer(classesByName: ReadonlyMap<string, ServiceConstructor>): ServiceContainer
{
    return mailClassesTree.createContainer({ compiledClassRegistry: mailClassesTree.compiledClassRegistryFor(classesByName) });
}

/** The refusal the guard gives `candidate`, failing the case when it passes. */
async function refusalOf(container: ServiceContainer, candidate: unknown): Promise<InvalidMailClassError>
{
    const outcome = await MailClassGuard.requireSendable(container, candidate).then(
        () => null,
        (refusal: unknown) => refusal
    );

    if (outcome instanceof InvalidMailClassError)
    {
        return outcome;
    }

    throw new Error(`Expected InvalidMailClassError, and got ${outcome === null ? "a placed mail class" : String(outcome)}.`);
}

/** The refusal `requirePlaced()` gives `candidate`, failing the case when it passes. */
function placementRefusalOf(container: ServiceContainer, candidate: unknown): InvalidMailClassError
{
    try
    {
        MailClassGuard.requirePlaced(container, candidate);
    }
    catch (refusal)
    {
        if (refusal instanceof InvalidMailClassError)
        {
            return refusal;
        }

        throw refusal;
    }

    throw new Error("Expected InvalidMailClassError, and got a placed mail class.");
}

beforeAll(async () =>
{
    mailClassesTree = await ScannedFixtureTree.scan(MAIL_CLASSES_APP_PATH);
});

describe("MailClassGuard.requireSendable — a mail class the container can find again", () =>
{
    test("a scanned, exported mail class passes, with the key the scan recorded for it and its name as its source declares it", async () =>
    {
        const placed = await MailClassGuard.requireSendable(developmentContainer(), GuardPlacedMail);

        expect(placed.mailClass).toBe(GuardPlacedMail);
        expect(placed.classKey).toBe(mailClassesTree.classKeyOf("GuardPlacedMail"));
        expect(placed.className).toBe("GuardPlacedMail");
    });

    test("the key it passes with loads the very class that was checked", async () =>
    {
        const container = developmentContainer();
        const placed = await MailClassGuard.requireSendable(container, GuardPlacedMail);

        expect(await container.loadConstructorByClassKey(placed.classKey)).toBe(GuardPlacedMail as unknown as ServiceConstructor);
    });

    test("a mail class bound as transient passes, since each send still builds its own instance", async () =>
    {
        const container = developmentContainer();

        container.bind(GuardPlacedMail, GuardPlacedMail);

        expect((await MailClassGuard.requireSendable(container, GuardPlacedMail)).className).toBe("GuardPlacedMail");
    });

    test("in a built app, a mail class the build registered passes by its identity, under the same key", async () =>
    {
        const container = builtContainer(new Map<string, ServiceConstructor>([["GuardPlacedMail", GuardPlacedMail as unknown as ServiceConstructor]]));
        const placed = await MailClassGuard.requireSendable(container, GuardPlacedMail);

        expect(placed.mailClass).toBe(GuardPlacedMail);
        expect(placed.classKey).toBe(mailClassesTree.classKeyOf("GuardPlacedMail"));
    });
});

describe("MailClassGuard.requireSendable — what is not a mail class", () =>
{
    test("a class that does not extend MailMessage is refused as not a mail class, by its name, even when the scan found it", async () =>
    {
        const refusal = await refusalOf(developmentContainer(), GreetingWording);

        expect(refusal.reason).toBe(InvalidMailClassReason.NotAMailClass);
        expect(refusal.className).toBe("GreetingWording");
        expect(refusal.message).toContain("'GreetingWording' is not a mail class.");
    });

    test("a class's name as text, a plain object, a number, null and undefined are refused as not a mail class, named by their kind", async () =>
    {
        const container = developmentContainer();
        const strayValues: readonly (readonly [unknown, string])[] = [
            ["GuardPlacedMail", "a value of type string"],
            [{ subjectLine: "not an inline mail the guard reads" }, "a value of type object"],
            [42, "a value of type number"],
            [null, "a value of type object"],
            [undefined, "a value of type undefined"],
        ];

        for (const [strayValue, describedAs] of strayValues)
        {
            const refusal = await refusalOf(container, strayValue);

            expect(refusal.reason).toBe(InvalidMailClassReason.NotAMailClass);
            expect(refusal.className).toBe(describedAs);
        }
    });

    test("a function that returns a mail class is refused as not a mail class: the class itself is what is passed", async () =>
    {
        const refusal = await refusalOf(developmentContainer(), unexportedMailClass);

        expect(refusal.reason).toBe(InvalidMailClassReason.NotAMailClass);
        expect(refusal.className).toBe("unexportedMailClass");
    });

    test("a mail built with new is refused as an instance, naming its class and saying to pass the class and its props", async () =>
    {
        const refusal = await refusalOf(developmentContainer(), new GuardPlacedMail());

        expect(refusal.reason).toBe(InvalidMailClassReason.Instance);
        expect(refusal.className).toBe("GuardPlacedMail");
        expect(refusal.message).toContain("A mail was handed over already built ('GuardPlacedMail').");
    });

    test("an object that only carries the name 'constructor' of a mail class's kind is not taken for a mail: it is recognised by the class's own mark", async () =>
    {
        const lookalike = { constructor: { name: "GuardPlacedMail" }, subject: (): string => "x" };
        const refusal = await refusalOf(developmentContainer(), lookalike);

        expect(refusal.reason).toBe(InvalidMailClassReason.NotAMailClass);
    });
});

describe("MailClassGuard.requireSendable — a mail class that cannot be built afresh for each send", () =>
{
    test("a mail class bound as a singleton is refused as not transient, saying to remove the binding", async () =>
    {
        const container = developmentContainer();

        container.singleton(GuardPlacedMail, GuardPlacedMail);

        const refusal = await refusalOf(container, GuardPlacedMail);

        expect(refusal.reason).toBe(InvalidMailClassReason.NotTransient);
        expect(refusal.className).toBe("GuardPlacedMail");
        expect(refusal.message).toContain("is bound as a singleton or request-scoped.");
    });

    test("a mail class bound as request-scoped is refused as not transient", async () =>
    {
        const container = developmentContainer();

        container.requestScoped(GuardPlacedMail, GuardPlacedMail);

        expect((await refusalOf(container, GuardPlacedMail)).reason).toBe(InvalidMailClassReason.NotTransient);
    });

    test("the binding is judged before the class's place, so a singleton that is also unscanned is refused for its binding", async () =>
    {
        const container = developmentContainer();

        container.singleton(DeclaredOutsideTheTreeMail, DeclaredOutsideTheTreeMail);

        expect((await refusalOf(container, DeclaredOutsideTheTreeMail)).reason).toBe(InvalidMailClassReason.NotTransient);
    });
});

describe("MailClassGuard.requireSendable — a mail class the container could not find again", () =>
{
    test("a mail class its file does not export is refused as unexported, by the name its source declares", async () =>
    {
        const refusal = await refusalOf(developmentContainer(), unexportedMailClass());

        expect(refusal.reason).toBe(InvalidMailClassReason.Unexported);
        expect(refusal.className).toBe("UnexportedMail");
        expect(refusal.message).toContain("is not exported from its file, so a built app could not find it.");
    });

    test("a mail class declared in a file the scan never reads is refused as unscanned", async () =>
    {
        const refusal = await refusalOf(developmentContainer(), DeclaredOutsideTheTreeMail);

        expect(refusal.reason).toBe(InvalidMailClassReason.Unscanned);
        expect(refusal.className).toBe("DeclaredOutsideTheTreeMail");
        expect(refusal.message).toContain("is declared outside the folders the app's classes are read from.");
    });

    test("each of two mail classes of one name is refused as ambiguous, since development cannot tell them apart", async () =>
    {
        const container = developmentContainer();
        const first = await refusalOf(container, GuardTwinMail);
        const second = await refusalOf(container, SecondGuardTwinMail);

        expect(GuardTwinMail).not.toBe(SecondGuardTwinMail);
        expect(first.reason).toBe(InvalidMailClassReason.Ambiguous);
        expect(first.className).toBe("GuardTwinMail");
        expect(first.message).toContain("More than one class named 'GuardTwinMail' was found");
        expect(second.reason).toBe(InvalidMailClassReason.Ambiguous);
    });

    // Development places a class by its name, so without the guard's
    // comparison of the loaded class this one would be placed under the
    // scanned class's key, and a queued mail of it would build that class.
    test("an unscanned mail class that shares its name with a scanned one is refused as unscanned, never placed under the other's key", async () =>
    {
        const refusal = await refusalOf(developmentContainer(), ImpostorOfPlacedMail);

        expect(ImpostorOfPlacedMail.name).toBe("GuardPlacedMail");
        expect(ImpostorOfPlacedMail).not.toBe(GuardPlacedMail);
        expect(refusal.reason).toBe(InvalidMailClassReason.Unscanned);
    });

    test("in a built app, a scanned mail class the build did not register is refused as unscanned, as it would be in production", async () =>
    {
        const container = builtContainer(new Map<string, ServiceConstructor>([["GreetingWording", GreetingWording]]));
        const refusal = await refusalOf(container, GuardPlacedMail);

        expect(refusal.reason).toBe(InvalidMailClassReason.Unscanned);
        expect(refusal.className).toBe("GuardPlacedMail");
    });

    test("in a built app, a class with a registered class's name but another identity is refused as unscanned", async () =>
    {
        const container = builtContainer(new Map<string, ServiceConstructor>([["GuardPlacedMail", GuardPlacedMail as unknown as ServiceConstructor]]));

        expect((await refusalOf(container, ImpostorOfPlacedMail)).reason).toBe(InvalidMailClassReason.Unscanned);
    });
});

describe("MailClassGuard.requirePlaced — the checks that load nothing, as the server starts", () =>
{
    test("a scanned, exported mail class is placed at once, with no promise to wait on, under the key the scan recorded", () =>
    {
        const placed = MailClassGuard.requirePlaced(developmentContainer(), GuardPlacedMail);

        expect(placed instanceof Promise).toBe(false);
        expect(placed.classKey).toBe(mailClassesTree.classKeyOf("GuardPlacedMail"));
        expect(placed.className).toBe("GuardPlacedMail");
    });

    test("a class that does not extend MailMessage is refused as not a mail class", () =>
    {
        expect(placementRefusalOf(developmentContainer(), GreetingWording).reason).toBe(InvalidMailClassReason.NotAMailClass);
    });

    test("a value that is not a class at all is refused as not a mail class, named by its kind", () =>
    {
        const refusal = placementRefusalOf(developmentContainer(), "GuardPlacedMail");

        expect([refusal.reason, refusal.className]).toEqual([InvalidMailClassReason.NotAMailClass, "a value of type string"]);
    });

    test("a mail built with new is refused as an instance", () =>
    {
        expect(placementRefusalOf(developmentContainer(), new GuardPlacedMail()).reason).toBe(InvalidMailClassReason.Instance);
    });

    test("a mail class bound as a singleton is refused as not transient", () =>
    {
        const container = developmentContainer();

        container.singleton(GuardPlacedMail, GuardPlacedMail);

        expect(placementRefusalOf(container, GuardPlacedMail).reason).toBe(InvalidMailClassReason.NotTransient);
    });

    test("a mail class its file does not export is refused as unexported, by the name its source declares", () =>
    {
        const refusal = placementRefusalOf(developmentContainer(), unexportedMailClass());

        expect([refusal.reason, refusal.className]).toEqual([InvalidMailClassReason.Unexported, "UnexportedMail"]);
    });

    test("a mail class declared in a file the scan never reads is refused as unscanned", () =>
    {
        expect(placementRefusalOf(developmentContainer(), DeclaredOutsideTheTreeMail).reason).toBe(InvalidMailClassReason.Unscanned);
    });

    test("a mail class whose name two scanned classes share is refused as ambiguous", () =>
    {
        expect(placementRefusalOf(developmentContainer(), GuardTwinMail).reason).toBe(InvalidMailClassReason.Ambiguous);
    });

    test("in a built app, a scanned mail class the build did not register is refused as unscanned", () =>
    {
        const container = builtContainer(new Map<string, ServiceConstructor>([["GreetingWording", GreetingWording]]));

        expect(placementRefusalOf(container, GuardPlacedMail).reason).toBe(InvalidMailClassReason.Unscanned);
    });

    // The one check it leaves to requireSendable(): loading the class by
    // its key. Development places a class by its name, so an unscanned
    // class sharing a scanned one's name is placed here, and refused at
    // its send, before any mail is built.
    test("an unscanned class sharing a scanned one's name is placed, since nothing is loaded, and refused when it is sent", async () =>
    {
        const container = developmentContainer();

        expect(MailClassGuard.requirePlaced(container, ImpostorOfPlacedMail).className).toBe("GuardPlacedMail");
        expect((await refusalOf(container, ImpostorOfPlacedMail)).reason).toBe(InvalidMailClassReason.Unscanned);
    });
});

describe("InvalidMailClassError — what each reason tells the reader to do", () =>
{
    test("every reason has a message of its own that names the class", () =>
    {
        const messages = Object.values(InvalidMailClassReason).map((reason) => new InvalidMailClassError("WelcomeMail", reason).message);

        expect(new Set(messages).size).toBe(Object.values(InvalidMailClassReason).length);
        expect(messages.every((message) => message.includes("'WelcomeMail'"))).toBe(true);
    });

    test("the reason for a queued mail whose class is gone says the mail is not sent and to queue it again", () =>
    {
        const message = new InvalidMailClassError("WelcomeMail", InvalidMailClassReason.NoLongerFound).message;

        expect(message).toContain("which this application no longer has where the mail was queued from");
        expect(message).toEndWith("The mail is not sent: queue it again.");
    });
});
