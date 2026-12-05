import { describe, expect, test } from "bun:test";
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
 * user's request has ended.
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
