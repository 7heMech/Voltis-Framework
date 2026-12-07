import { describe, expect, test } from "bun:test";
import { Auth } from "@voltis/modules/Auth/Auth";
import { EmailVerification } from "@voltis/modules/Auth/EmailVerification";
import { MagicLinks } from "@voltis/modules/Auth/MagicLinks";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import { RequestAuth } from "@voltis/modules/Auth/RequestAuth";
import type { AuthUserId } from "@voltis/modules/Auth/Types/AuthUserId";
import { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext, RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * Whether one request can ever read another request's user. Each
 * request's sign-in state is kept against its own context, and nothing
 * the process shares holds a user, so this file runs requests as
 * different users at the same time through the kernel, each reading
 * `context.user` after an await that lets the others run: from a route's
 * handler, from a guest's request, from a later request, and from a
 * stream's producer that runs after its handler has returned and another
 * user's request has ended. It also notes every own field of the four
 * managers behind the facades and of the lifecycle that loads each
 * request's user, which live for the whole process, and pins that
 * requests calling the facades leave each field as it was.
 */

const PASSWORD = "correct horse battery staple";

/** The email of the user `context` acts as, or `null` for a guest. */
function emailOf(context: RouteContext): string | null
{
    return context.user === null ? null : TestUsersTable.rowOf(context.user).email;
}

/**
 * A route that reads `context.user`, tells `arrived` it is waiting, then
 * waits for `released` and reads `context.user` again: the second read is
 * made after every other request waiting at the same gate has run.
 */
function readUserAroundGate(arrived: () => void, released: Promise<void>): RouteHandler
{
    return async function readUserBeforeAndAfterGate(context: RouteContext): Promise<HttpResponse>
    {
        const before = emailOf(context);

        arrived();
        await released;

        return context.response.json({ before: before, after: emailOf(context) });
    };
}

/**
 * A route that answers with a stream whose producer tells `started` it
 * is running, then waits for `released` before it reads `context.user`
 * and writes the email it read.
 */
function streamUserAfterGate(started: PromiseWithResolvers<void>, released: Promise<void>): RouteHandler
{
    return function streamUser(context: RouteContext): HttpResponse
    {
        return context.response.stream(async function writeUserOnceReleased(stream): Promise<void>
        {
            started.resolve();
            await released;
            await stream.write(emailOf(context) ?? "guest");
        });
    };
}

function whoAmI(context: RouteContext): HttpResponse
{
    return context.response.json({ user: emailOf(context) });
}

/**
 * A count of arrivals that settles `allArrived` once `expected` requests
 * have arrived, so a case releases them together only when every one is
 * waiting.
 */
function arrivalsOf(expected: number): { readonly arrive: () => void; readonly allArrived: Promise<void> }
{
    const allArrived = Promise.withResolvers<void>();
    let arrivedCount = 0;

    return {
        arrive: function arrive(): void
        {
            arrivedCount += 1;

            if (arrivedCount === expected)
            {
                allArrived.resolve();
            }
        },
        allArrived: allArrived.promise,
    };
}

/**
 * A route that calls each manager through its facade, for the user the
 * request acts as, or, for a guest, for Ada, found by her address, and
 * keeps the request's context, its `context.auth` and every user it
 * handled in `handledInRequests`.
 */
function callEveryFacade(handledInRequests: object[]): RouteHandler
{
    return async function callEveryFacadeAndAnswer(context: RouteContext): Promise<HttpResponse>
    {
        const emailAddress = emailOf(context) ?? "ada@example.test";
        const foundByEmail = await Auth.findUserByEmail(emailAddress);

        if (foundByEmail === null)
        {
            throw new Error(`The fake database holds no user with ${emailAddress}.`);
        }

        const userId = TestUsersTable.rowOf(foundByEmail).id as AuthUserId;
        const foundById = await Auth.findUser(userId);
        const isUsersPassword = await Passwords.verify(userId, PASSWORD);

        await EmailVerification.codeStatus(foundByEmail);
        await MagicLinks.send(emailAddress);
        handledInRequests.push(context, context.auth, foundByEmail);
        handledInRequests.push(...[context.user, foundById].filter((user) => user !== null));

        return context.response.json({ user: emailOf(context), isUsersPassword: isUsersPassword });
    };
}

/**
 * The objects that live for the whole process and serve every request:
 * the four managers behind the facades, and the lifecycle that loads
 * each request's user.
 */
function processWideAuthObjects(wiring: AuthTestWiring): ReadonlyMap<string, object>
{
    return new Map<string, object>([
        ["AuthManager", Auth.current()],
        ["PasswordManager", Passwords.current()],
        ["EmailVerifier", EmailVerification.current()],
        ["MagicLinkManager", MagicLinks.current()],
        ["AuthLifecycle", wiring.lifecycle],
    ]);
}

/** Every own field of each object, keyed `<object>.<field>` (`AuthManager.hashManager`), with the value it holds now. */
function ownFieldsOf(holders: ReadonlyMap<string, object>): ReadonlyMap<string, unknown>
{
    return new Map([...holders].flatMap(([holderName, holder]) => Reflect.ownKeys(holder).map(
        (fieldKey) => [`${holderName}.${String(fieldKey)}`, Reflect.get(holder, fieldKey)] as const
    )));
}

/** The fields that hold another value than they did, compared by identity, or that only one of the two notes has. */
function fieldsChangedBetween(before: ReadonlyMap<string, unknown>, after: ReadonlyMap<string, unknown>): readonly string[]
{
    const fieldNames = new Set([...before.keys(), ...after.keys()]);

    return [...fieldNames].filter((fieldName) =>
    {
        return before.has(fieldName) !== after.has(fieldName) || Object.is(before.get(fieldName), after.get(fieldName)) === false;
    });
}

/** A wiring whose users table holds Ada and Grace, with the sign-in route and `whoami`. */
async function wiringWithUsers(): Promise<AuthTestWiring>
{
    const wiring = await AuthTestWiring.create();
    const passwordHash = await wiring.hashes.make(PASSWORD);

    wiring.database.hold(TestUsersTable.TABLE_NAME, [
        TestUsersTable.heldRow({ id: 1, email: "ada@example.test", passwordHash: passwordHash }),
        TestUsersTable.heldRow({ id: 2, email: "grace@example.test", firstName: "Grace", passwordHash: passwordHash }),
    ]);
    wiring.signInRoute();
    wiring.webRoute("GET", "/whoami", whoAmI);

    return wiring;
}

AuthTestWiring.installIsolation();

describe("one request never reads another request's user", () =>
{
    test("two requests at once as different users each read their own context.user, before and after an await that lets the other run", async () =>
    {
        const wiring = await wiringWithUsers();
        const arrivals = arrivalsOf(2);
        const released = Promise.withResolvers<void>();

        wiring.webRoute("GET", "/read-around-gate", readUserAroundGate(arrivals.arrive, released.promise));

        const ada = await wiring.signedInClient("ada@example.test", PASSWORD);
        const grace = await wiring.signedInClient("grace@example.test", PASSWORD);
        const adaRequest = ada.send("GET", "/read-around-gate");
        const graceRequest = grace.send("GET", "/read-around-gate");

        await arrivals.allArrived;
        released.resolve();

        const [adaAnswer, graceAnswer] = await Promise.all([adaRequest, graceRequest]);

        expect(await adaAnswer.response.json()).toEqual({ before: "ada@example.test", after: "ada@example.test" });
        expect(await graceAnswer.response.json()).toEqual({ before: "grace@example.test", after: "grace@example.test" });
    });

    test("a guest's request made while a signed-in request waits reads no user", async () =>
    {
        const wiring = await wiringWithUsers();
        const arrivals = arrivalsOf(2);
        const released = Promise.withResolvers<void>();

        wiring.webRoute("GET", "/read-around-gate", readUserAroundGate(arrivals.arrive, released.promise));

        const ada = await wiring.signedInClient("ada@example.test", PASSWORD);
        const adaRequest = ada.send("GET", "/read-around-gate");
        const guestRequest = wiring.client().send("GET", "/read-around-gate");

        await arrivals.allArrived;
        released.resolve();

        const [adaAnswer, guestAnswer] = await Promise.all([adaRequest, guestRequest]);

        expect(await guestAnswer.response.json()).toEqual({ before: null, after: null });
        expect(await adaAnswer.response.json()).toEqual({ before: "ada@example.test", after: "ada@example.test" });
    });

    test("a guest's request after a signed-in one reads no user: nothing outside a request holds the user it loaded", async () =>
    {
        const wiring = await wiringWithUsers();
        const ada = await wiring.signedInClient("ada@example.test", PASSWORD);

        const adaAnswer = await ada.send("GET", "/whoami");
        const guestAnswer = await wiring.client().send("GET", "/whoami");

        expect(await adaAnswer.response.json()).toEqual({ user: "ada@example.test" });
        expect(await guestAnswer.response.json()).toEqual({ user: null });
    });

    test("a stream's producer reads its own request's user, after its handler has returned and another user's request has run and ended", async () =>
    {
        const wiring = await wiringWithUsers();
        const started = Promise.withResolvers<void>();
        const released = Promise.withResolvers<void>();

        wiring.webRoute("GET", "/stream-user", streamUserAfterGate(started, released.promise));

        const ada = await wiring.signedInClient("ada@example.test", PASSWORD);
        const grace = await wiring.signedInClient("grace@example.test", PASSWORD);
        const adaStream = await ada.send("GET", "/stream-user");
        const adaBody = adaStream.response.text();

        await started.promise;

        const graceAnswer = await grace.send("GET", "/whoami");

        released.resolve();

        expect(await graceAnswer.response.json()).toEqual({ user: "grace@example.test" });
        expect(await adaBody).toBe("ada@example.test");
    });

    test("two streams' producers running at once as different users each write their own user", async () =>
    {
        const wiring = await wiringWithUsers();
        const adaStarted = Promise.withResolvers<void>();
        const graceStarted = Promise.withResolvers<void>();
        const released = Promise.withResolvers<void>();

        wiring.webRoute("GET", "/stream-ada", streamUserAfterGate(adaStarted, released.promise));
        wiring.webRoute("GET", "/stream-grace", streamUserAfterGate(graceStarted, released.promise));

        const ada = await wiring.signedInClient("ada@example.test", PASSWORD);
        const grace = await wiring.signedInClient("grace@example.test", PASSWORD);
        const adaBody = (await ada.send("GET", "/stream-ada")).response.text();
        const graceBody = (await grace.send("GET", "/stream-grace")).response.text();

        await Promise.all([adaStarted.promise, graceStarted.promise]);
        released.resolve();

        expect(await Promise.all([adaBody, graceBody])).toEqual(["ada@example.test", "grace@example.test"]);
    });
});

describe("the objects every request shares", () =>
{
    test("the four managers and the lifecycle hold what they held at boot after requests as two users and as a guest have called every facade: no field holds a context, a context.auth or a user", async () =>
    {
        const wiring = await wiringWithUsers();
        const handledInRequests: object[] = [];
        const fieldsAtBoot = ownFieldsOf(processWideAuthObjects(wiring));

        wiring.webRoute("POST", "/call-every-facade", callEveryFacade(handledInRequests));

        const ada = await wiring.signedInClient("ada@example.test", PASSWORD);
        const grace = await wiring.signedInClient("grace@example.test", PASSWORD);
        const answers = [
            await ada.send("POST", "/call-every-facade"),
            await grace.send("POST", "/call-every-facade"),
            await wiring.client().send("POST", "/call-every-facade"),
        ];
        const fieldsAfterRequests = ownFieldsOf(processWideAuthObjects(wiring));

        // The lifecycle keeps each request's sign-in in a WeakMap keyed by
        // the request's context. The map is one of its fields and stays
        // the same map, and as a WeakMap it keeps no context alive.
        const fieldsHoldingRequestObjects = [...fieldsAfterRequests].filter(([, value]) =>
        {
            return value instanceof Context || value instanceof RequestAuth || handledInRequests.includes(value as object);
        });

        expect(await Promise.all(answers.map(async (answer) => await answer.response.json()))).toEqual([
            { user: "ada@example.test", isUsersPassword: true },
            { user: "grace@example.test", isUsersPassword: true },
            { user: null, isUsersPassword: true },
        ]);
        expect(fieldsChangedBetween(fieldsAtBoot, fieldsAfterRequests)).toEqual([]);
        expect(fieldsHoldingRequestObjects.map(([fieldName]) => fieldName)).toEqual([]);
    });
});
