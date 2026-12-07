import { describe, expect, test } from "bun:test";

import { Auth } from "@voltis/modules/Auth/Auth";
import { ImpersonationEndReason } from "@voltis/modules/Auth/Enums/ImpersonationEndReason";
import { ImpersonationRefusal } from "@voltis/modules/Auth/Enums/ImpersonationRefusal";
import { ImpersonationRuleMissingError } from "@voltis/modules/Auth/Errors/ImpersonationRuleMissingError";
import { InvalidAuthOptionError } from "@voltis/modules/Auth/Errors/InvalidAuthOptionError";
import { NotImpersonatingError } from "@voltis/modules/Auth/Errors/NotImpersonatingError";
import { UserNotFoundError } from "@voltis/modules/Auth/Errors/UserNotFoundError";
import { ImpersonationEndedEvent } from "@voltis/modules/Auth/Events/ImpersonationEndedEvent";
import { ImpersonationStartedEvent } from "@voltis/modules/Auth/Events/ImpersonationStartedEvent";
import { UserSignedOutEvent } from "@voltis/modules/Auth/Events/UserSignedOutEvent";
import { ImpersonationActiveException } from "@voltis/modules/Auth/Exceptions/ImpersonationActiveException";
import { ImpersonationRefusedException } from "@voltis/modules/Auth/Exceptions/ImpersonationRefusedException";
import { AllowWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/AllowWhileImpersonatingMiddleware";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { ImpersonateOptions } from "@voltis/modules/Auth/Types/ImpersonateOptions";
import type { ImpersonationRule } from "@voltis/modules/Auth/Types/ImpersonationRule";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { UnauthorisedException } from "@voltis/modules/Http/Exceptions/UnauthorisedException";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionSchema } from "@voltis/modules/Session/SessionSchema";
import type { SessionRecord } from "@voltis/modules/Session/Types/SessionRecord";
import { AuthModuleBoot } from "@voltis/modules/Testing/Internal/Auth/AuthModuleBoot";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { AuthTestWiringOptions } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";
import type { SignedInClient } from "@voltis/modules/Testing/Internal/Auth/SignedInClient";
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";
import type { FakeOrmAnswer, FakeOrmDatabase } from "@voltis/modules/Testing/Internal/Database/FakeOrmDatabase";
import { recordsCapturedOnChannel } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { SentRequest } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import type { PlainDataValue } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * Signing in as another user, through the real kernel, the loader and
 * the session over the fakes: `context.auth.impersonate()` and
 * `stopImpersonating()`, every refusal and the order they come in, what
 * a start and a stop change about the session, and every way the loader
 * ends an impersonation by itself on a later request.
 *
 * It is needed because the session stays the impersonator's own
 * throughout, and only a record in it makes a request act as the other
 * user. These cases pin that nobody the app's rule does not answer
 * exactly `true` for, and nobody at all in an app that gives no rule,
 * is ever let in, that the rule is asked again on every request, that
 * each ending (the time limit, the rule, the other user gone, the
 * impersonator's own session gone) leaves the request as the
 * impersonator or a guest and never as the other user, and that a
 * record a stored row was made to hold is removed rather than trusted.
 */

const PASSWORD = "correct horse battery staple";

const ADMIN = { id: 1, email: "admin@example.test" } as const;

const ADA = { id: 2, email: "ada@example.test" } as const;

const BOB = { id: 3, email: "bob@example.test" } as const;

const ADMIN_UUID = "0b1e8c52-6d0a-4c4f-9d7e-2a3b4c5d6e7f";

const ADA_UUID = "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";

/** The read of one user's whole row by id, which the loader and every finder send. */
const USER_ROW_BY_ID = '"users"."updated_at" as "c7" from "users" where "users"."id" = $1';

/** `auth.impersonation.maxDuration` when a case names none. */
const DEFAULT_TIME_LIMIT_MS = 60 * 60 * 1000;

const CartSession = SessionSchema.define("cart", { coupon: SessionSchema.value<string>() });

/** What a request did with the work a case handed it. */
type RequestOutcome =
    | { readonly outcome: "returned"; readonly value: unknown }
    | { readonly outcome: "threw"; readonly error: unknown }
    | { readonly outcome: "not-run" };

/** Work a case runs inside one request, with that request's context. */
type RequestWork = (context: RouteContext) => Promise<unknown>;

/** Who a request acted as, as the routes below answer it: every id as text. */
type RequestIdentity = {
    readonly userId: string | null;
    readonly authId: string | null;
    readonly impersonatorId: string | null;
    readonly isAuthenticated: boolean;
    readonly isImpersonating: boolean;
    readonly impersonationEndsAtMs: number | null;
    readonly sessionUserId: string | null;
};

/** One request a case ran work in: what the kernel answered, and what the work did. */
type RanRequest = {
    readonly sent: SentRequest;
    readonly outcome: RequestOutcome;
};

/**
 * The app's rule for who may sign in as whom, which a case changes as it
 * runs. It allows the admin, and nobody else, unless a case says
 * otherwise, and records the two users it was handed each time.
 */
class ChangeableImpersonationRule
{
    public answer: (impersonatorId: unknown, targetId: unknown) => unknown = (impersonatorId) => impersonatorId === ADMIN.id;

    public readonly askedAbout: { readonly impersonatorId: unknown; readonly targetId: unknown; readonly targetEmail: unknown }[] = [];

    public readonly rule: ImpersonationRule = async (signedInUser, targetUser) =>
    {
        const impersonatorRow = TestUsersTable.rowOf(signedInUser);
        const targetRow = TestUsersTable.rowOf(targetUser);

        this.askedAbout.push({ impersonatorId: impersonatorRow.id, targetId: targetRow.id, targetEmail: targetRow.email });

        // An app's rule can answer anything at runtime; the type is what
        // the app is meant to answer, and the cases try what it is not.
        return await this.answer(impersonatorRow.id, targetRow.id) as boolean;
    };
}

/**
 * The Auth module with three users and a sign-in route, and the routes
 * these cases send requests to: one that runs a case's work inside the
 * request, with and without the mark that lets a route run while
 * signed in as another user, one that answers who the request is, two
 * writes and one that stores a value of the app's own in the session.
 */
class ImpersonationScenario
{
    private pendingWork: RequestWork | null = null;

    private lastOutcome: RequestOutcome = { outcome: "not-run" };

    private constructor(
        public readonly wiring: AuthTestWiring,
        public readonly impersonationRule: ChangeableImpersonationRule
    ) {}

    public static async create(options: AuthTestWiringOptions & { readonly withRule?: boolean } = {}): Promise<ImpersonationScenario>
    {
        const impersonationRule = new ChangeableImpersonationRule();
        const { withRule, ...wiringOptions } = options;
        const wiring = await AuthTestWiring.create({
            ...wiringOptions,
            ...(withRule === false ? {} : { allowImpersonationWhen: impersonationRule.rule }),
        });
        const scenario = new ImpersonationScenario(wiring, impersonationRule);

        scenario.registerRoutes();

        return scenario;
    }

    /** Holds the three users as rows with `PASSWORD`, under the ids given. */
    public async holdUsers(ids: { readonly admin: number | string; readonly ada: number | string; readonly bob: number | string } = {
        admin: ADMIN.id,
        ada: ADA.id,
        bob: BOB.id,
    }): Promise<void>
    {
        const passwordHash = await this.wiring.hashes.make(PASSWORD);

        this.wiring.database.hold(TestUsersTable.TABLE_NAME, [
            TestUsersTable.heldRow({ id: ids.admin, email: ADMIN.email, firstName: "Admin", passwordHash: passwordHash }),
            TestUsersTable.heldRow({ id: ids.ada, email: ADA.email, firstName: "Ada", passwordHash: passwordHash }),
            TestUsersTable.heldRow({ id: ids.bob, email: BOB.email, firstName: "Bob", passwordHash: passwordHash }),
        ]);
    }

    /** A client signed in as the user with `emailAddress`. */
    public async signedIn(emailAddress: string): Promise<SignedInClient>
    {
        return await this.wiring.signedInClient(emailAddress, PASSWORD);
    }

    /**
     * Runs `work` inside one request of `client`'s session, a `POST` on a
     * route in the web group, and answers what the kernel answered and
     * what the work did. The route carries the mark that lets a route run
     * while signed in as another user, unless `marked` is false.
     */
    public async run(client: SignedInClient, work: RequestWork, options: { readonly marked?: boolean } = {}): Promise<RanRequest>
    {
        this.pendingWork = work;
        this.lastOutcome = { outcome: "not-run" };

        const sent = await client.send("POST", options.marked === false ? "/run-unmarked" : "/run");

        this.pendingWork = null;

        return { sent: sent, outcome: this.lastOutcome };
    }

    /** Who `client`'s next request is, as the loader finds it. */
    public async whoIs(client: SignedInClient): Promise<RequestIdentity>
    {
        return await (await client.send("GET", "/whoami")).response.json() as RequestIdentity;
    }

    /** The one stored session whose user is `userId`. Fails when there is not exactly one. */
    public storedSessionOf(userId: number | string): SessionRecord
    {
        const records = this.wiring.sessionStore.storedRecords().filter((record) => String(record.userId) === String(userId));
        const [onlyRecord] = records;

        if (onlyRecord === undefined || records.length !== 1)
        {
            throw new Error(`Expected one stored session of user ${String(userId)}, and the store holds ${records.length}.`);
        }

        return onlyRecord;
    }

    /** How many stored sessions belong to `userId`. */
    public storedSessionCountOf(userId: number | string): number
    {
        return this.wiring.sessionStore.storedRecords().filter((record) => String(record.userId) === String(userId)).length;
    }

    /**
     * Writes `storedValue` into the stored session of `userId` as the
     * record of an impersonation, as a row edited by hand outside the
     * framework would hold it.
     */
    public storeImpersonationRecord(userId: number | string, storedValue: PlainDataValue): void
    {
        const record = this.storedSessionOf(userId);

        this.wiring.sessionStore.seed({ ...record, values: { ...record.values, [SessionFrameworkKeys.AUTH_IMPERSONATION]: storedValue } });
    }

    /** The names of the events heard since `heardBefore` of them had been heard. */
    public eventNamesSince(heardBefore: number): readonly string[]
    {
        return this.wiring.events.namesHeard().slice(heardBefore);
    }

    private registerRoutes(): void
    {
        this.wiring.signInRoute();
        this.wiring.webRoute("GET", "/whoami", (context) => context.response.json(ImpersonationScenario.identityOf(context)));
        this.wiring.webRoute("POST", "/run", async (context) => await this.runPendingWork(context))
            .middleware(AllowWhileImpersonatingMiddleware);
        this.wiring.webRoute("POST", "/run-unmarked", async (context) => await this.runPendingWork(context));
        this.wiring.webRoute("POST", "/write", (context) => context.response.json(ImpersonationScenario.identityOf(context)));
        this.wiring.webRoute("POST", "/write-allowed", (context) => context.response.json(ImpersonationScenario.identityOf(context)))
            .middleware(AllowWhileImpersonatingMiddleware);
        this.wiring.webRoute("POST", "/cart/coupon", ImpersonationScenario.rememberCoupon)
            .middleware(AllowWhileImpersonatingMiddleware);
    }

    private async runPendingWork(context: RouteContext): Promise<HttpResponse>
    {
        const work = this.pendingWork;

        if (work === null)
        {
            throw new Error("A request reached the scenario's work route with no work handed to it.");
        }

        try
        {
            this.lastOutcome = { outcome: "returned", value: await work(context) };
        }
        catch (thrown)
        {
            this.lastOutcome = { outcome: "threw", error: thrown };

            throw thrown;
        }

        return context.response.json(ImpersonationScenario.identityOf(context));
    }

    private static rememberCoupon(context: RouteContext): HttpResponse
    {
        context.session.put(CartSession.coupon, "SPRING");

        return context.response.noContent();
    }

    private static identityOf(context: RouteContext): RequestIdentity
    {
        const impersonator = context.auth.impersonator;
        const sessionUserId = context.session.userId;

        return {
            userId: context.user === null ? null : String(TestUsersTable.rowOf(context.user).id),
            authId: context.auth.id === null ? null : String(context.auth.id),
            impersonatorId: impersonator === null ? null : String(TestUsersTable.rowOf(impersonator).id),
            isAuthenticated: context.auth.isAuthenticated,
            isImpersonating: context.auth.isImpersonating,
            impersonationEndsAtMs: context.auth.impersonationEndsAt === null ? null : context.auth.impersonationEndsAt.toEpochMilliseconds(),
            sessionUserId: sessionUserId === null ? null : String(sessionUserId),
        };
    }
}

/** A scenario with the three users held. */
async function scenarioWithUsers(options: AuthTestWiringOptions & { readonly withRule?: boolean } = {}): Promise<ImpersonationScenario>
{
    const scenario = await ImpersonationScenario.create(options);

    await scenario.holdUsers();

    return scenario;
}

/** Work that signs the request's user in as the user with `targetId`, read first through `Auth.findUserOrFail()`. */
function impersonating(targetId: number | string, options?: ImpersonateOptions): RequestWork
{
    return async (context) => await context.auth.impersonate(await Auth.findUserOrFail(targetId), options);
}

/** Work that stops being signed in as another user. */
const stoppingImpersonation: RequestWork = async (context) =>
{
    await context.auth.stopImpersonating();
};

/** Options an app built from values it did not check, which the option types would refuse. */
function uncheckedOptions(options: object): ImpersonateOptions
{
    return options as unknown as ImpersonateOptions;
}

/** What `outcome` threw. Fails the case when the work returned instead, or never ran. */
function thrownBy(outcome: RequestOutcome): unknown
{
    if (outcome.outcome !== "threw")
    {
        throw new Error(`expected the work to throw, and it ${outcome.outcome === "returned" ? "returned" : "never ran"}`);
    }

    return outcome.error;
}

/** The user `outcome` returned, as the row of the test users table. */
function userReturnedBy(outcome: RequestOutcome): ReturnType<typeof TestUsersTable.rowOf>
{
    if (outcome.outcome !== "returned")
    {
        throw new Error(`expected the work to return a user, and it ${outcome.outcome === "threw" ? "threw" : "never ran"}`);
    }

    return TestUsersTable.rowOf(outcome.value as AuthUser);
}

/** How many reads of the row of the user with `userId` were sent after the first `sentBefore` statements. */
function readsOfUserSince(database: FakeOrmDatabase, sentBefore: number, userId: number | string): number
{
    return database.statements().slice(sentBefore)
        .filter((statement) => statement.text.includes(USER_ROW_BY_ID) && String(statement.parameters[0]) === String(userId))
        .length;
}

/** Moves the frozen clock to `millisecondsAfterFreeze` past the moment `installIsolation()` froze it at. */
function moveClockTo(millisecondsAfterFreeze: number): void
{
    Clock.bind(new FrozenClock(AuthTestWiring.FROZEN_AT.plus({ milliseconds: millisecondsAfterFreeze })));
}

AuthTestWiring.installIsolation();

describe("impersonate() — who may sign in as another user", () =>
{
    test("a guest is answered with a 401, and nobody is impersonated", async () =>
    {
        const scenario = await scenarioWithUsers();
        const guest = scenario.wiring.client();

        const ran = await scenario.run(guest, async (context) => await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: ADA.id })));

        expect(thrownBy(ran.outcome)).toBeInstanceOf(UnauthorisedException);
        expect(ran.sent.response.status).toBe(401);
        expect(scenario.impersonationRule.askedAbout).toEqual([]);
        expect((await scenario.whoIs(guest)).isImpersonating).toBe(false);
    });

    test("a user the rule does not allow is refused with a 403 whose code is impersonation_refused, and stays themself", async () =>
    {
        const scenario = await scenarioWithUsers();
        const ada = await scenario.signedIn(ADA.email);

        const ran = await scenario.run(ada, impersonating(BOB.id));
        const refusal = thrownBy(ran.outcome);

        expect(refusal).toBeInstanceOf(ImpersonationRefusedException);
        expect((refusal as ImpersonationRefusedException).refusal).toBe(ImpersonationRefusal.Rule);
        expect(ran.sent.response.status).toBe(403);
        expect(await ran.sent.response.json()).toMatchObject({ code: "impersonation_refused" });
        expect(await scenario.whoIs(ada)).toMatchObject({ userId: String(ADA.id), isImpersonating: false, impersonatorId: null });
    });

    test.each([
        ["false", false],
        ["undefined", undefined],
        ["null", null],
        ["zero", 0],
        ["empty text", ""],
        ["the text true", "true"],
        ["the number one", 1],
        ["an object", {}],
        ["an array holding true", [true]],
        ["a Boolean object wrapping true", Object(true)],
        ["a promise of the text yes", Promise.resolve("yes")],
    ])("a rule that answers %s, anything but exactly true, is a no, and nobody is impersonated", async (_label, answer) =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        scenario.impersonationRule.answer = () => answer;

        const ran = await scenario.run(admin, impersonating(ADA.id));

        expect((thrownBy(ran.outcome) as ImpersonationRefusedException).refusal).toBe(ImpersonationRefusal.Rule);
        expect(scenario.impersonationRule.askedAbout).toHaveLength(1);
        expect((await scenario.whoIs(admin)).isImpersonating).toBe(false);
    });

    test("a rule that answers a promise of true allows it, as the rule's type says", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        scenario.impersonationRule.answer = async () => await Promise.resolve(true);

        const ran = await scenario.run(admin, impersonating(ADA.id));

        expect(userReturnedBy(ran.outcome).id).toBe(ADA.id);
    });

    test("a rule that throws is a no, and its failure is logged on the Auth channel with both ids and what it threw", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        scenario.impersonationRule.answer = () =>
        {
            throw new Error("the rule's own lookup failed");
        };

        const ran = await scenario.run(admin, impersonating(ADA.id));
        const ruleFailures = (await recordsCapturedOnChannel(scenario.wiring.log, "Auth"))
            .filter((record) => record.message.includes("allowImpersonationWhen rule given to Auth.configure() threw"));

        expect((thrownBy(ran.outcome) as ImpersonationRefusedException).refusal).toBe(ImpersonationRefusal.Rule);
        expect(ruleFailures).toHaveLength(1);
        expect(ruleFailures[0]?.level).toBe(LogLevel.ERROR);
        expect(ruleFailures[0]?.context).toMatchObject({ impersonatorId: ADMIN.id, userId: ADA.id, error: "the rule's own lookup failed" });
        expect((await scenario.whoIs(admin)).isImpersonating).toBe(false);
    });

    test("with no rule given to Auth.configure(), it throws ImpersonationRuleMissingError naming the setting to add, and nobody is impersonated", async () =>
    {
        const scenario = await scenarioWithUsers({ withRule: false });
        const admin = await scenario.signedIn(ADMIN.email);

        const ran = await scenario.run(admin, impersonating(ADA.id));
        const missingRule = thrownBy(ran.outcome);

        expect(missingRule).toBeInstanceOf(ImpersonationRuleMissingError);
        expect((missingRule as ImpersonationRuleMissingError).code).toBe("auth-impersonation-rule-missing");
        expect((missingRule as ImpersonationRuleMissingError).message).toContain("allowImpersonationWhen");
        expect((await scenario.whoIs(admin)).isImpersonating).toBe(false);
    });

    test("the error for a missing rule is answered with a 500 whose body names nothing of the app's set-up or the call", async () =>
    {
        const scenario = await scenarioWithUsers({ withRule: false });
        const admin = await scenario.signedIn(ADMIN.email);

        const ran = await scenario.run(admin, impersonating(ADA.id));
        const body = await ran.sent.response.text();

        expect(ran.sent.response.status).toBe(500);
        expect(body).not.toContain("allowImpersonationWhen");
        expect(body).not.toContain("Auth.configure");
        expect(body).not.toContain("impersonate");
    });
});

describe("impersonate() — naming oneself", () =>
{
    test.each([
        ["the id as a number", ADMIN.id],
        ["the same id written as text", String(ADMIN.id)],
    ])("naming oneself by %s is refused as oneself before the user is read, and the rule is never asked", async (_label, ownId) =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);
        const sentBefore = scenario.wiring.database.statements().length;

        const ran = await scenario.run(admin, async (context) => await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: ownId })));

        expect((thrownBy(ran.outcome) as ImpersonationRefusedException).refusal).toBe(ImpersonationRefusal.OwnAccount);
        expect(await ran.sent.response.json()).toMatchObject({ code: "impersonation_refused" });
        expect(readsOfUserSince(scenario.wiring.database, sentBefore, ADMIN.id)).toBe(1);
        expect(scenario.impersonationRule.askedAbout).toEqual([]);
    });

    // Postgres reads each of these as the integer 1, so each finds the
    // impersonator's own row. The fake compares ids as text, so the read
    // is answered here as Postgres answers it: with the row the session's
    // own read found.
    test.each([
        ["with a leading zero", "01"],
        ["with a plus sign", "+1"],
        ["with a space in front", " 1"],
        ["with a space after", "1 "],
        ["as a JavaScript bigint", 1n],
    ])("naming oneself by another spelling of the id, %s, which finds one's own row, is refused as oneself and the rule is never asked", async (_label, spelling) =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);
        let ownRowAnswer: FakeOrmAnswer | null = null;

        scenario.wiring.database
            .reshapeAnswerToNextStatementContaining(USER_ROW_BY_ID, (answer) =>
            {
                ownRowAnswer = answer;

                return answer;
            })
            .reshapeAnswerToNextStatementContaining(USER_ROW_BY_ID, (answer) => ownRowAnswer ?? answer);

        const ran = await scenario.run(admin, async (context) => await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: spelling })));
        const refusal = thrownBy(ran.outcome) as ImpersonationRefusedException;

        expect(refusal).toBeInstanceOf(ImpersonationRefusedException);
        expect(refusal.refusal).toBe(ImpersonationRefusal.OwnAccount);
        expect(refusal.message).toContain("yourself");
        expect(scenario.impersonationRule.askedAbout).toEqual([]);
        expect((await scenario.whoIs(admin)).isImpersonating).toBe(false);
    });
});

describe("impersonate() — a user who cannot be read", () =>
{
    test("a user who has no row throws UserNotFoundError, whose message names the statement and never the id", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        const ran = await scenario.run(admin, async (context) => await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: 987_654_321 })));
        const notFound = thrownBy(ran.outcome);

        expect(notFound).toBeInstanceOf(UserNotFoundError);
        expect((notFound as UserNotFoundError).message).toContain('from "users"');
        expect((notFound as UserNotFoundError).message).not.toContain("987654321");
        expect(ran.sent.response.status).toBe(404);
        expect(scenario.impersonationRule.askedAbout).toEqual([]);
    });

    test.each([
        ["text that is no integer", "ada"],
        ["a fraction written as text", "1.0"],
        ["a number in exponent form", "1e0"],
        ["one past the largest bigint key", "9223372036854775808"],
        ["a fraction", 2.5],
        ["null", null],
        ["an object", { id: ADA.id }],
        ["true", true],
    ])("an id the key column could never hold, %s, throws UserNotFoundError without reading the users table for it", async (_label, outsideId) =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);
        const sentBefore = scenario.wiring.database.statements().length;

        const ran = await scenario.run(admin, async (context) => await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: outsideId })));

        expect(thrownBy(ran.outcome)).toBeInstanceOf(UserNotFoundError);
        expect(scenario.wiring.database.statements().slice(sentBefore).filter((statement) => statement.text.includes(USER_ROW_BY_ID))).toHaveLength(1);
        expect(scenario.impersonationRule.askedAbout).toEqual([]);
    });

    test("an id inherited from a prototype is never read, so the call finds nobody", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        const ran = await scenario.run(admin, async (context) => await context.auth.impersonate(TestUsersTable.appBuiltUser(Object.create({ id: ADA.id }))));

        expect(thrownBy(ran.outcome)).toBeInstanceOf(UserNotFoundError);
        expect((await scenario.whoIs(admin)).isImpersonating).toBe(false);
    });

    test("the user object a caller passes is read for its id alone: the rule is handed the row the table holds, and the request acts as that row", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        const ran = await scenario.run(admin, async (context) =>
            await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: ADA.id, email: "stale@example.test", firstName: "Stale" })));

        expect(scenario.impersonationRule.askedAbout).toEqual([{ impersonatorId: ADMIN.id, targetId: ADA.id, targetEmail: ADA.email }]);
        expect(userReturnedBy(ran.outcome).email).toBe(ADA.email);
    });
});

describe("impersonate() — options it cannot use", () =>
{
    test.each([
        ["readOnly", "the text yes", { readOnly: "yes" }],
        ["readOnly", "the number one", { readOnly: 1 }],
        ["readOnly", "null", { readOnly: null }],
        ["maxDuration", "a Duration of nothing", { maxDuration: Duration.ofMilliseconds(0) }],
        ["maxDuration", "a negative Duration", { maxDuration: Duration.ofMilliseconds(-1) }],
        ["maxDuration", "a Duration holding a month, which has no fixed length", { maxDuration: Duration.ofMonths(1) }],
        ["maxDuration", "a Duration past the latest time an instant can hold", { maxDuration: Duration.ofDays(200_000_000) }],
        ["maxDuration", "a number of milliseconds, not a Duration", { maxDuration: 60_000 }],
        ["maxDuration", "text", { maxDuration: "1 hour" }],
        ["reason", "a number", { reason: 5 }],
        ["reason", "text holding a lone surrogate", { reason: "Ticket \uD800" }],
        ["reason", "an object", { reason: { text: "Ticket 42" } }],
    ])("%s given %s throws InvalidAuthOptionError naming it, before the other user is read or the rule asked", async (optionName, _label, options) =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);
        const sentBefore = scenario.wiring.database.statements().length;

        const ran = await scenario.run(admin, async (context) =>
            await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: ADA.id }), uncheckedOptions(options)));
        const refusal = thrownBy(ran.outcome);

        expect(refusal).toBeInstanceOf(InvalidAuthOptionError);
        expect((refusal as InvalidAuthOptionError).optionName).toBe(optionName);
        expect((refusal as InvalidAuthOptionError).call).toBe("context.auth.impersonate()");
        expect(readsOfUserSince(scenario.wiring.database, sentBefore, ADA.id)).toBe(0);
        expect(scenario.impersonationRule.askedAbout).toEqual([]);
        expect((await scenario.whoIs(admin)).isImpersonating).toBe(false);
    });

    test("a readOnly option inherited from a prototype is never read, so the setting's read-only default stands", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, async (context) =>
            await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: ADA.id }), uncheckedOptions(Object.create({ readOnly: false }))));

        expect(scenario.wiring.events.onlyEventOf(ImpersonationStartedEvent).isReadOnly).toBe(true);
        expect((await admin.send("POST", "/write")).response.status).toBe(403);
    });
});

describe("impersonate() — the order of its refusals", () =>
{
    test("a guest naming an id that cannot be read, with options it cannot use, is answered with the 401 first", async () =>
    {
        const scenario = await scenarioWithUsers();

        const ran = await scenario.run(scenario.wiring.client(), async (context) =>
            await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: "nobody" }), uncheckedOptions({ readOnly: "yes" })));

        expect(thrownBy(ran.outcome)).toBeInstanceOf(UnauthorisedException);
    });

    test("one already signed in as another user, naming themself with options it cannot use, is refused as already impersonating first", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));

        const ran = await scenario.run(admin, async (context) =>
            await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: ADMIN.id }), uncheckedOptions({ readOnly: "yes" })));

        expect((thrownBy(ran.outcome) as ImpersonationRefusedException).refusal).toBe(ImpersonationRefusal.AlreadyImpersonating);
    });

    test("naming oneself with options it cannot use is refused as oneself before the options are read", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        const ran = await scenario.run(admin, async (context) =>
            await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: ADMIN.id }), uncheckedOptions({ maxDuration: "forever" })));

        expect((thrownBy(ran.outcome) as ImpersonationRefusedException).refusal).toBe(ImpersonationRefusal.OwnAccount);
    });

    test("options it cannot use, beside a user who has no row, are refused for the options before the user is read", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        const ran = await scenario.run(admin, async (context) =>
            await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: 987_654_321 }), uncheckedOptions({ reason: 5 })));

        expect(thrownBy(ran.outcome)).toBeInstanceOf(InvalidAuthOptionError);
    });

    test("with no rule given, a user who has no row throws UserNotFoundError, since the read comes before the rule", async () =>
    {
        const scenario = await scenarioWithUsers({ withRule: false });
        const admin = await scenario.signedIn(ADMIN.email);

        const ran = await scenario.run(admin, async (context) => await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: 987_654_321 })));

        expect(thrownBy(ran.outcome)).toBeInstanceOf(UserNotFoundError);
    });

    test("with no rule given, naming oneself by another spelling is refused as oneself before the missing rule is noticed", async () =>
    {
        const scenario = await scenarioWithUsers({ withRule: false });
        const admin = await scenario.signedIn(ADMIN.email);

        const ran = await scenario.run(admin, async (context) => await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: 1n })));

        expect((thrownBy(ran.outcome) as ImpersonationRefusedException).refusal).toBe(ImpersonationRefusal.OwnAccount);
    });
});

describe("impersonate() — a user the rule allows", () =>
{
    test("is signed in as the other user for the rest of the request, and the call answers that user", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        const ran = await scenario.run(admin, impersonating(ADA.id));

        expect(userReturnedBy(ran.outcome).id).toBe(ADA.id);
        expect(await ran.sent.response.json()).toMatchObject({
            userId: String(ADA.id),
            authId: String(ADA.id),
            impersonatorId: String(ADMIN.id),
            isImpersonating: true,
        });
    });

    test("is signed in as the other user on the next request, with the impersonator behind them", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));

        expect(await scenario.whoIs(admin)).toMatchObject({
            userId: String(ADA.id),
            authId: String(ADA.id),
            impersonatorId: String(ADMIN.id),
            isAuthenticated: true,
            isImpersonating: true,
        });
    });

    test("the session stays the impersonator's own, on the same row", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);
        const rowBefore = scenario.storedSessionOf(ADMIN.id);

        await scenario.run(admin, impersonating(ADA.id));

        expect(scenario.storedSessionOf(ADMIN.id).id).toBe(rowBefore.id);
        expect(scenario.storedSessionCountOf(ADA.id)).toBe(0);
        expect((await scenario.whoIs(admin)).sessionUserId).toBe(String(ADMIN.id));
    });

    test("the session is given a new ID and a new CSRF token, and the answer sets the new cookie", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);
        const rowBefore = scenario.storedSessionOf(ADMIN.id);

        const ran = await scenario.run(admin, impersonating(ADA.id));
        const rowAfter = scenario.storedSessionOf(ADMIN.id);

        expect(rowAfter.tokenHash).not.toBe(rowBefore.tokenHash);
        expect(SessionTestWiring.csrfTokenStoredIn(rowAfter)).not.toBeNull();
        expect(SessionTestWiring.csrfTokenStoredIn(rowAfter)).not.toBe(SessionTestWiring.csrfTokenStoredIn(rowBefore));
        expect(ran.sent.sessionSetCookie).not.toBeNull();
    });

    test("the values the app stored in the session are removed, and the framework's own are kept", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await admin.send("POST", "/cart/coupon");

        expect(SessionTestWiring.applicationValuesOf(scenario.storedSessionOf(ADMIN.id))).toEqual({ "cart.coupon": "SPRING" });

        await scenario.run(admin, impersonating(ADA.id));

        const rowAfter = scenario.storedSessionOf(ADMIN.id);

        expect(SessionTestWiring.applicationValuesOf(rowAfter)).toEqual({});
        expect(rowAfter.values[SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]).toBe(TestUsersTable.STORED_STAMP);
    });

    test("ImpersonationStartedEvent is dispatched with both ids, read-only, the time limit and the session's row, and no sign-in or sign-out event is", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);
        const heardBefore = scenario.wiring.events.namesHeard().length;

        await scenario.run(admin, impersonating(ADA.id));

        const started = scenario.wiring.events.onlyEventOf(ImpersonationStartedEvent);

        expect(scenario.eventNamesSince(heardBefore)).toEqual(["ImpersonationStartedEvent"]);
        expect(started.impersonatorId).toBe(ADMIN.id);
        expect(started.userId).toBe(ADA.id);
        expect(started.reason).toBeNull();
        expect(started.isReadOnly).toBe(true);
        expect(started.maxDurationMs).toBe(DEFAULT_TIME_LIMIT_MS);
        expect(started.sessionId).toBe(scenario.storedSessionOf(ADMIN.id).id);
    });

    test.each([
        ["a bell and a line feed", "Ticket\x07 42\n", "Ticket 42"],
        ["a line separator and a paragraph separator", "\u2028Ticket 42\u2029", "Ticket 42"],
        ["a NUL, a DEL and a C1 control", "Ticket\x00\x7F\x85 42", "Ticket 42"],
        ["white space at each end", "  Ticket 42  ", "Ticket 42"],
        ["an emoji, whose surrogate pair is kept whole", "Ticket \u{1F642}", "Ticket \u{1F642}"],
        ["nothing but control characters and separators", "\x00\x1F\u2028", null],
        ["empty text", "", null],
    ])("a reason holding %s is carried on the event with its control characters removed", async (_label, givenReason, carriedReason) =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { reason: givenReason }));

        expect(scenario.wiring.events.onlyEventOf(ImpersonationStartedEvent).reason).toBe(carriedReason);
    });

    test("the reason is never kept in the session", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { reason: "Support ticket 4711" }));

        expect(JSON.stringify(scenario.storedSessionOf(ADMIN.id).values)).not.toContain("4711");
    });

    test("the Auth channel records the start with both ids, the reason, the mode, the time limit and the session's row", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { reason: "Ticket\x07 42" }));

        const startRecords = (await recordsCapturedOnChannel(scenario.wiring.log, "Auth"))
            .filter((record) => record.message === "A user was signed in as another user.");

        expect(startRecords).toHaveLength(1);
        expect(startRecords[0]?.level).toBe(LogLevel.INFO);
        expect(startRecords[0]?.context).toEqual({
            impersonatorId: ADMIN.id,
            userId: ADA.id,
            reason: "Ticket 42",
            readOnly: true,
            maxDurationMs: DEFAULT_TIME_LIMIT_MS,
            sessionId: scenario.storedSessionOf(ADMIN.id).id,
        });
    });

    test("readOnly and maxDuration default to auth.impersonation's settings when the call names neither", async () =>
    {
        const scenario = await scenarioWithUsers({
            auth: { ...AuthModuleBoot.DEFAULT_AUTH_CONFIG, impersonation: { readOnly: false, maxDuration: Duration.ofMinutes(5) } },
        });
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));

        const started = scenario.wiring.events.onlyEventOf(ImpersonationStartedEvent);

        expect(started.isReadOnly).toBe(false);
        expect(started.maxDurationMs).toBe(5 * 60 * 1000);
    });

    test("the call's own readOnly and maxDuration take the place of the settings", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { readOnly: false, maxDuration: Duration.ofMinutes(10) }));

        const started = scenario.wiring.events.onlyEventOf(ImpersonationStartedEvent);

        expect(started.isReadOnly).toBe(false);
        expect(started.maxDurationMs).toBe(10 * 60 * 1000);
    });

    test("impersonate(user, { readOnly: false }): a request that would change something runs, as the other user", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { readOnly: false }));

        const write = await admin.send("POST", "/write");

        expect(write.response.status).toBe(200);
        expect(await write.response.json()).toMatchObject({ userId: String(ADA.id), impersonatorId: String(ADMIN.id) });
    });
});

describe("impersonationEndsAt", () =>
{
    test("is null while nobody is signed in as another user", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        expect((await scenario.whoIs(admin)).impersonationEndsAtMs).toBeNull();
    });

    test("while it lasts, is the time it ends by itself: its time limit after it started", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { maxDuration: Duration.ofMinutes(20) }));
        moveClockTo(5 * 60 * 1000);

        expect((await scenario.whoIs(admin)).impersonationEndsAtMs).toBe(AuthTestWiring.FROZEN_AT.toEpochMilliseconds() + 20 * 60 * 1000);
    });

    test("is null again once it is stopped", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        await scenario.run(admin, stoppingImpersonation);

        expect((await scenario.whoIs(admin)).impersonationEndsAtMs).toBeNull();
    });
});

describe("while signed in as another user", () =>
{
    test("the rule is asked again on every request, handed both users as just read", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));

        const askedBefore = scenario.impersonationRule.askedAbout.length;

        await scenario.whoIs(admin);
        await scenario.whoIs(admin);

        expect(scenario.impersonationRule.askedAbout.slice(askedBefore)).toEqual([
            { impersonatorId: ADMIN.id, targetId: ADA.id, targetEmail: ADA.email },
            { impersonatorId: ADMIN.id, targetId: ADA.id, targetEmail: ADA.email },
        ]);
    });

    test("one impersonation is never started inside another: a second is refused as already impersonating, and the first goes on", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));

        const ran = await scenario.run(admin, impersonating(BOB.id));

        expect((thrownBy(ran.outcome) as ImpersonationRefusedException).refusal).toBe(ImpersonationRefusal.AlreadyImpersonating);
        expect(await ran.sent.response.json()).toMatchObject({ code: "impersonation_refused" });
        expect(await scenario.whoIs(admin)).toMatchObject({ userId: String(ADA.id), impersonatorId: String(ADMIN.id) });
    });

    test.each([
        ["authenticate()", async (context: RouteContext) => await context.auth.authenticate({ email: BOB.email, password: PASSWORD })],
        ["tryAuthenticate()", async (context: RouteContext) => await context.auth.tryAuthenticate({ email: BOB.email, password: PASSWORD })],
        ["establishSession()", async (context: RouteContext) => await context.auth.establishSession(await Auth.findUserOrFail(BOB.id))],
        ["authenticateWithMagicLink()", async (context: RouteContext) => await context.auth.authenticateWithMagicLink("not-a-token")],
        ["changePassword()", async (context: RouteContext) =>
            await context.auth.changePassword({ currentPassword: PASSWORD, password: "a brand new passphrase" })],
    ])("%s is refused with a 403 whose code is impersonating, before any password is checked", async (_call, work) =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        scenario.wiring.hashes.resetCounts();

        const ran = await scenario.run(admin, work);

        expect(thrownBy(ran.outcome)).toBeInstanceOf(ImpersonationActiveException);
        expect(ran.sent.response.status).toBe(403);
        expect(await ran.sent.response.json()).toMatchObject({ code: "impersonating" });
        expect(scenario.wiring.hashes.verificationCount).toBe(0);
        expect(scenario.wiring.hashes.hashCount).toBe(0);
    });

    test("none of those refusals changes who the request is", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        await scenario.run(admin, async (context) => await context.auth.authenticate({ email: BOB.email, password: PASSWORD }));
        await scenario.run(admin, async (context) => await context.auth.establishSession(await Auth.findUserOrFail(BOB.id)));

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: String(ADA.id), impersonatorId: String(ADMIN.id), isImpersonating: true });
        expect(scenario.storedSessionCountOf(BOB.id)).toBe(0);
    });
});

describe("stopImpersonating()", () =>
{
    test("its route needs the mark in read-only mode: one without it is refused with impersonation_read_only, and it goes on", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));

        const ran = await scenario.run(admin, stoppingImpersonation, { marked: false });

        expect(ran.outcome).toEqual({ outcome: "not-run" });
        expect(ran.sent.response.status).toBe(403);
        expect(await ran.sent.response.json()).toMatchObject({ code: "impersonation_read_only" });
        expect((await scenario.whoIs(admin)).isImpersonating).toBe(true);
    });

    test("the user is the impersonator again for the rest of the request and on the next, on the same session's row", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);
        const rowBefore = scenario.storedSessionOf(ADMIN.id);

        await scenario.run(admin, impersonating(ADA.id));

        const ran = await scenario.run(admin, stoppingImpersonation);

        expect(await ran.sent.response.json()).toMatchObject({ userId: String(ADMIN.id), impersonatorId: null, isImpersonating: false });
        expect(await scenario.whoIs(admin)).toMatchObject({ userId: String(ADMIN.id), impersonatorId: null, isImpersonating: false });
        expect(scenario.storedSessionOf(ADMIN.id).id).toBe(rowBefore.id);
        expect(scenario.storedSessionOf(ADMIN.id).values[SessionFrameworkKeys.AUTH_IMPERSONATION]).toBeUndefined();
    });

    test("the session is given a new ID and a new CSRF token", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));

        const rowBefore = scenario.storedSessionOf(ADMIN.id);
        const ran = await scenario.run(admin, stoppingImpersonation);
        const rowAfter = scenario.storedSessionOf(ADMIN.id);

        expect(rowAfter.tokenHash).not.toBe(rowBefore.tokenHash);
        expect(SessionTestWiring.csrfTokenStoredIn(rowAfter)).not.toBe(SessionTestWiring.csrfTokenStoredIn(rowBefore));
        expect(ran.sent.sessionSetCookie).not.toBeNull();
    });

    test("the values the app stored in the session while it lasted are removed", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        await admin.send("POST", "/cart/coupon");

        expect(SessionTestWiring.applicationValuesOf(scenario.storedSessionOf(ADMIN.id))).toEqual({ "cart.coupon": "SPRING" });

        await scenario.run(admin, stoppingImpersonation);

        expect(SessionTestWiring.applicationValuesOf(scenario.storedSessionOf(ADMIN.id))).toEqual({});
    });

    test("ImpersonationEndedEvent is dispatched with both ids, why and the session's row, and no sign-out or sign-in event is", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));

        const heardBefore = scenario.wiring.events.namesHeard().length;

        await scenario.run(admin, stoppingImpersonation);

        const ended = scenario.wiring.events.onlyEventOf(ImpersonationEndedEvent);

        expect(scenario.eventNamesSince(heardBefore)).toEqual(["ImpersonationEndedEvent"]);
        expect(ended.impersonatorId).toBe(ADMIN.id);
        expect(ended.userId).toBe(ADA.id);
        expect(ended.reason).toBe(ImpersonationEndReason.Stopped);
        expect(ended.sessionId).toBe(scenario.storedSessionOf(ADMIN.id).id);
    });

    test("the Auth channel records the end with both ids, why and the session's row", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        await scenario.run(admin, stoppingImpersonation);

        const endRecords = (await recordsCapturedOnChannel(scenario.wiring.log, "Auth"))
            .filter((record) => record.message === "A user stopped being signed in as another user.");

        expect(endRecords).toHaveLength(1);
        expect(endRecords[0]?.context).toEqual({
            impersonatorId: ADMIN.id,
            userId: ADA.id,
            endedBecause: ImpersonationEndReason.Stopped,
            sessionId: scenario.storedSessionOf(ADMIN.id).id,
        });
    });

    test.each([
        ["a signed-in user who is not signed in as anyone", true],
        ["a guest", false],
    ])("called by %s it throws NotImpersonatingError, answered with a 500 whose body names nothing of the call", async (_label, isSignedIn) =>
    {
        const scenario = await scenarioWithUsers();
        const client = isSignedIn ? await scenario.signedIn(ADMIN.email) : scenario.wiring.client();

        const ran = await scenario.run(client, stoppingImpersonation);
        const notImpersonating = thrownBy(ran.outcome);

        expect(notImpersonating).toBeInstanceOf(NotImpersonatingError);
        expect((notImpersonating as NotImpersonatingError).code).toBe("auth-not-impersonating");
        expect(ran.sent.response.status).toBe(500);
        expect(await ran.sent.response.text()).not.toContain("stopImpersonating");
    });
});

describe("invalidateSession() while signed in as another user", () =>
{
    test("signs the impersonator out altogether: the request is a guest's and the session's row is gone", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));

        const ran = await scenario.run(admin, async (context) => await context.auth.invalidateSession());

        expect(await ran.sent.response.json()).toMatchObject({ userId: null, impersonatorId: null, isAuthenticated: false, isImpersonating: false });
        expect(scenario.storedSessionCountOf(ADMIN.id)).toBe(0);
        expect(await scenario.whoIs(admin)).toMatchObject({ userId: null, isAuthenticated: false, isImpersonating: false });
    });

    test("the impersonation is reported as ended with its session, beside the impersonator's sign-out", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));

        const heardBefore = scenario.wiring.events.namesHeard().length;

        await scenario.run(admin, async (context) => await context.auth.invalidateSession());

        expect(scenario.eventNamesSince(heardBefore).toSorted()).toEqual(["ImpersonationEndedEvent", "SessionInvalidatedEvent", "UserSignedOutEvent"]);
        expect(scenario.wiring.events.onlyEventOf(ImpersonationEndedEvent)).toMatchObject({
            impersonatorId: ADMIN.id,
            userId: ADA.id,
            reason: ImpersonationEndReason.SessionEnded,
        });
        expect(scenario.wiring.events.onlyEventOf(UserSignedOutEvent).userId).toBe(ADMIN.id);
    });
});

describe("it ends by itself at its time limit", () =>
{
    const FIVE_MINUTES_MS = 5 * 60 * 1000;

    test("until the limit is reached the request is the other user, one millisecond before included", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { maxDuration: Duration.ofMinutes(5) }));
        moveClockTo(FIVE_MINUTES_MS - 1);

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: String(ADA.id), isImpersonating: true });
    });

    test("at the very millisecond of the limit it has ended, and a request that changes nothing goes on as the impersonator", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { maxDuration: Duration.ofMinutes(5) }));
        moveClockTo(FIVE_MINUTES_MS);

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: String(ADMIN.id), impersonatorId: null, isImpersonating: false });
    });

    test("the request that finds it passed and would change something is refused with impersonation_ended, even on a route marked to run while signed in as another user", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { maxDuration: Duration.ofMinutes(5) }));
        moveClockTo(FIVE_MINUTES_MS + 1);

        const ran = await scenario.run(admin, async () => "the handler ran");

        expect(ran.outcome).toEqual({ outcome: "not-run" });
        expect(ran.sent.response.status).toBe(403);
        expect(await ran.sent.response.json()).toMatchObject({ code: "impersonation_ended" });
    });

    test("a request without the mark that finds it passed is refused for its ending, not for read-only mode", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { maxDuration: Duration.ofMinutes(5), readOnly: false }));
        moveClockTo(FIVE_MINUTES_MS + 1);

        const write = await admin.send("POST", "/write");

        expect(write.response.status).toBe(403);
        expect(await write.response.json()).toMatchObject({ code: "impersonation_ended" });
    });

    test("from then on the request is the impersonator, on the same session's row with a new ID and a new CSRF token", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { maxDuration: Duration.ofMinutes(5) }));

        const rowBefore = scenario.storedSessionOf(ADMIN.id);

        moveClockTo(FIVE_MINUTES_MS + 1);

        const ending = await admin.send("GET", "/whoami");
        const rowAfter = scenario.storedSessionOf(ADMIN.id);

        expect(rowAfter.id).toBe(rowBefore.id);
        expect(rowAfter.tokenHash).not.toBe(rowBefore.tokenHash);
        expect(SessionTestWiring.csrfTokenStoredIn(rowAfter)).not.toBe(SessionTestWiring.csrfTokenStoredIn(rowBefore));
        expect(rowAfter.values[SessionFrameworkKeys.AUTH_IMPERSONATION]).toBeUndefined();
        expect(ending.sessionSetCookie).not.toBeNull();
        expect(await scenario.whoIs(admin)).toMatchObject({ userId: String(ADMIN.id), isImpersonating: false });
    });

    test("ImpersonationEndedEvent says time-limit, and nobody was signed out", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { maxDuration: Duration.ofMinutes(5) }));
        moveClockTo(FIVE_MINUTES_MS + 1);

        const heardBefore = scenario.wiring.events.namesHeard().length;

        await scenario.whoIs(admin);

        expect(scenario.eventNamesSince(heardBefore)).toEqual(["ImpersonationEndedEvent"]);
        expect(scenario.wiring.events.onlyEventOf(ImpersonationEndedEvent)).toMatchObject({
            impersonatorId: ADMIN.id,
            userId: ADA.id,
            reason: ImpersonationEndReason.TimeLimit,
        });
    });

    test("the time limit is judged before any read: the other user's row is not read and the rule is not asked", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { maxDuration: Duration.ofMinutes(5) }));
        moveClockTo(FIVE_MINUTES_MS + 1);

        const sentBefore = scenario.wiring.database.statements().length;
        const askedBefore = scenario.impersonationRule.askedAbout.length;

        await admin.send("GET", "/whoami");

        expect(readsOfUserSince(scenario.wiring.database, sentBefore, ADA.id)).toBe(0);
        expect(scenario.impersonationRule.askedAbout).toHaveLength(askedBefore);
    });

    test("the values the app stored in the session while it lasted are removed with it", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id, { maxDuration: Duration.ofMinutes(5) }));
        await admin.send("POST", "/cart/coupon");
        moveClockTo(FIVE_MINUTES_MS + 1);
        await scenario.whoIs(admin);

        expect(SessionTestWiring.applicationValuesOf(scenario.storedSessionOf(ADMIN.id))).toEqual({});
    });
});

describe("it ends by itself when its rule or its users change", () =>
{
    test("the rule changes its answer: the next request, which changes nothing, goes on as the impersonator, and the event says rule-refused", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        scenario.impersonationRule.answer = () => false;

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: String(ADMIN.id), isImpersonating: false });
        expect(scenario.wiring.events.onlyEventOf(ImpersonationEndedEvent).reason).toBe(ImpersonationEndReason.RuleRefused);
    });

    test("the rule changes its answer: the request that finds it and would change something is refused with impersonation_ended", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        scenario.impersonationRule.answer = () => false;

        const write = await admin.send("POST", "/write-allowed");

        expect(write.response.status).toBe(403);
        expect(await write.response.json()).toMatchObject({ code: "impersonation_ended" });
    });

    test("the rule starts to throw: the next request goes on as the impersonator, and the event says rule-refused", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        scenario.impersonationRule.answer = () =>
        {
            throw new Error("the rule's own lookup failed");
        };

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: String(ADMIN.id), isImpersonating: false });
        expect(scenario.wiring.events.onlyEventOf(ImpersonationEndedEvent).reason).toBe(ImpersonationEndReason.RuleRefused);
    });

    test("the app gives no rule any longer: a session's record of an impersonation is ended, so the next request goes on as the impersonator, the record is removed, and the event says rule-refused", async () =>
    {
        const scenario = await scenarioWithUsers({ withRule: false });
        const admin = await scenario.signedIn(ADMIN.email);

        // A record of an impersonation, as the session holds it from a
        // time when the app still gave a rule.
        scenario.storeImpersonationRecord(ADMIN.id, {
            impersonatorId: ADMIN.id,
            userId: ADA.id,
            startedAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds(),
            maxDurationMs: DEFAULT_TIME_LIMIT_MS,
            readOnly: true,
        });

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: String(ADMIN.id), impersonatorId: null, isImpersonating: false });
        expect(scenario.storedSessionOf(ADMIN.id).values[SessionFrameworkKeys.AUTH_IMPERSONATION]).toBeUndefined();
        expect(scenario.wiring.events.onlyEventOf(ImpersonationEndedEvent)).toMatchObject({
            impersonatorId: ADMIN.id,
            userId: ADA.id,
            reason: ImpersonationEndReason.RuleRefused,
        });
    });

    test("the other user is deleted: the next request goes on as the impersonator, and the event says user-gone", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        // The fake cannot stop holding a row, so the next request's two
        // reads of a user's row, the impersonator's and Ada's, are each
        // answered without Ada's row, as once she is deleted.
        const withoutAdasRow = (answer: FakeOrmAnswer): FakeOrmAnswer => ({
            ...answer,
            rows: answer.rows.filter((row) => Object.values(row).includes(ADA.email) === false),
        });

        scenario.wiring.database
            .reshapeAnswerToNextStatementContaining(USER_ROW_BY_ID, withoutAdasRow)
            .reshapeAnswerToNextStatementContaining(USER_ROW_BY_ID, withoutAdasRow);

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: String(ADMIN.id), impersonatorId: null, isImpersonating: false });
        expect(scenario.wiring.events.onlyEventOf(ImpersonationEndedEvent).reason).toBe(ImpersonationEndReason.UserGone);
    });

    test("the impersonator is signed out everywhere: the session is gone, so the next request is a guest's and never the other user's", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        await scenario.wiring.sessions?.manager.revokeAllForUser(ADMIN.id);

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: null, authId: null, isAuthenticated: false, isImpersonating: false });
    });

    test("the impersonator's own row is gone: the session ends, the request is a guest's, and the impersonation is reported as ended with its session", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        scenario.wiring.database.answerNoRowsToNextStatementContaining(USER_ROW_BY_ID);

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: null, isAuthenticated: false, isImpersonating: false });
        expect(scenario.wiring.events.onlyEventOf(ImpersonationEndedEvent)).toMatchObject({
            impersonatorId: ADMIN.id,
            userId: ADA.id,
            reason: ImpersonationEndReason.SessionEnded,
        });
        expect(scenario.storedSessionCountOf(ADMIN.id)).toBe(0);
    });
});

describe("a stored record of an impersonation that cannot be trusted", () =>
{
    test("a record made unreadable: the request goes on as the session's own user, never the other user, and the removal is logged", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        scenario.storeImpersonationRecord(ADMIN.id, "not a record");

        const sessionRowId = scenario.storedSessionOf(ADMIN.id).id;
        const identity = await scenario.whoIs(admin);
        const removals = (await recordsCapturedOnChannel(scenario.wiring.log, "Auth"))
            .filter((record) => record.message.includes("could not be read, so it was removed"));

        expect(identity).toMatchObject({ userId: String(ADMIN.id), impersonatorId: null, isImpersonating: false });
        expect(removals).toHaveLength(1);
        expect(removals[0]?.level).toBe(LogLevel.WARN);
        expect(removals[0]?.context).toEqual({
            sessionId: sessionRowId,
            userId: ADMIN.id,
            storedUnder: SessionFrameworkKeys.AUTH_IMPERSONATION,
        });
        expect(scenario.storedSessionOf(ADMIN.id).values[SessionFrameworkKeys.AUTH_IMPERSONATION]).toBeUndefined();
    });

    test("a record made unreadable: no impersonation event is dispatched for it", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        scenario.storeImpersonationRecord(ADMIN.id, "not a record");

        const heardBefore = scenario.wiring.events.namesHeard().length;

        await scenario.whoIs(admin);

        expect(scenario.eventNamesSince(heardBefore)).toEqual([]);
    });

    test("a record that names another impersonator than the session's user: removed and logged, and the request goes on as the session's own user", async () =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        scenario.storeImpersonationRecord(ADMIN.id, {
            impersonatorId: BOB.id,
            userId: ADA.id,
            startedAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds(),
            maxDurationMs: DEFAULT_TIME_LIMIT_MS,
            readOnly: false,
        });

        const identity = await scenario.whoIs(admin);
        const removals = (await recordsCapturedOnChannel(scenario.wiring.log, "Auth"))
            .filter((record) => record.message.includes("names a different impersonator"));

        expect(identity).toMatchObject({ userId: String(ADMIN.id), isImpersonating: false });
        expect(removals).toHaveLength(1);
        expect(scenario.storedSessionOf(ADMIN.id).values[SessionFrameworkKeys.AUTH_IMPERSONATION]).toBeUndefined();
    });

    test.each([
        ["a time limit that is no length of time", { maxDurationMs: -5 }],
        ["a read-only field rewritten as text to unlock writes", { readOnly: "false" }],
        ["an id of the other user the key could never hold", { userId: "ada" }],
        ["a start time that is not a whole number", { startedAtMs: 1.5 }],
    ])("a record holding %s is removed, and the request goes on as the session's own user", async (_label, tamperedFields) =>
    {
        const scenario = await scenarioWithUsers();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA.id));
        scenario.storeImpersonationRecord(ADMIN.id, {
            impersonatorId: ADMIN.id,
            userId: ADA.id,
            startedAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds(),
            maxDurationMs: DEFAULT_TIME_LIMIT_MS,
            readOnly: true,
            ...tamperedFields,
        });

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: String(ADMIN.id), isImpersonating: false });
        expect(scenario.storedSessionOf(ADMIN.id).values[SessionFrameworkKeys.AUTH_IMPERSONATION]).toBeUndefined();
    });
});

describe("a users table with a uuid key", () =>
{
    /** A scenario whose session and users table both key users by uuid. */
    async function uuidScenario(): Promise<ImpersonationScenario>
    {
        const scenario = await ImpersonationScenario.create({ sessions: { session: { userIdType: SessionUserIdType.Uuid } } });

        scenario.impersonationRule.answer = (impersonatorId) => impersonatorId === ADMIN_UUID;
        await scenario.holdUsers({ admin: ADMIN_UUID, ada: ADA_UUID, bob: "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a" });

        return scenario;
    }

    test("signing in as another user and stopping work through the loader with uuid ids", async () =>
    {
        const scenario = await uuidScenario();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA_UUID));

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: ADA_UUID, impersonatorId: ADMIN_UUID, sessionUserId: ADMIN_UUID });
        expect(scenario.storedSessionOf(ADMIN_UUID).values[SessionFrameworkKeys.AUTH_IMPERSONATION]).toMatchObject({
            impersonatorId: ADMIN_UUID,
            userId: ADA_UUID,
        });

        await scenario.run(admin, stoppingImpersonation);

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: ADMIN_UUID, isImpersonating: false });
    });

    // Postgres reads a uuid in capitals as the same key, so the read
    // finds the impersonator's own row. The fake compares ids as text,
    // so the read is answered here as Postgres answers it.
    test("naming oneself by one's uuid in capitals, which finds one's own row, is refused as oneself and the rule is never asked", async () =>
    {
        const scenario = await uuidScenario();
        const admin = await scenario.signedIn(ADMIN.email);
        let ownRowAnswer: FakeOrmAnswer | null = null;

        scenario.wiring.database
            .reshapeAnswerToNextStatementContaining(USER_ROW_BY_ID, (answer) =>
            {
                ownRowAnswer = answer;

                return answer;
            })
            .reshapeAnswerToNextStatementContaining(USER_ROW_BY_ID, (answer) => ownRowAnswer ?? answer);

        const askedBefore = scenario.impersonationRule.askedAbout.length;
        const ran = await scenario.run(admin, async (context) => await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: ADMIN_UUID.toUpperCase() })));

        expect((thrownBy(ran.outcome) as ImpersonationRefusedException).refusal).toBe(ImpersonationRefusal.OwnAccount);
        expect(scenario.impersonationRule.askedAbout).toHaveLength(askedBefore);
    });

    test.each([
        ["text that is no uuid", "not-a-uuid"],
        ["a uuid one character short", ADA_UUID.slice(0, -1)],
        ["a number", 2],
    ])("an id a uuid key could never hold, %s, throws UserNotFoundError", async (_label, outsideId) =>
    {
        const scenario = await uuidScenario();
        const admin = await scenario.signedIn(ADMIN.email);

        const ran = await scenario.run(admin, async (context) => await context.auth.impersonate(TestUsersTable.appBuiltUser({ id: outsideId })));

        expect(thrownBy(ran.outcome)).toBeInstanceOf(UserNotFoundError);
    });

    test("a record holding ids of a bigint key on a uuid table is removed, and the request goes on as the session's own user", async () =>
    {
        const scenario = await uuidScenario();
        const admin = await scenario.signedIn(ADMIN.email);

        await scenario.run(admin, impersonating(ADA_UUID));
        scenario.storeImpersonationRecord(ADMIN_UUID, {
            impersonatorId: 1,
            userId: 2,
            startedAtMs: AuthTestWiring.FROZEN_AT.toEpochMilliseconds(),
            maxDurationMs: DEFAULT_TIME_LIMIT_MS,
            readOnly: true,
        });

        expect(await scenario.whoIs(admin)).toMatchObject({ userId: ADMIN_UUID, isImpersonating: false });
    });
});
