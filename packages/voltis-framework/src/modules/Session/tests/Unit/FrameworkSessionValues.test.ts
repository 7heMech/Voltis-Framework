import { describe, expect, test } from "bun:test";

import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionClosedError } from "#voltis/modules/Session/Errors/SessionClosedError";
import { SessionValueError } from "#voltis/modules/Session/Errors/SessionValueError";
import { FrameworkSessionValues } from "#voltis/modules/Session/FrameworkSessionValues";
import { SessionFrameworkKeys } from "#voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionIdentity } from "#voltis/modules/Session/Internal/SessionIdentity";
import { SessionState } from "#voltis/modules/Session/Internal/SessionState";
import { RequestSession } from "#voltis/modules/Session/RequestSession";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import type { PlainDataValue } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * `FrameworkSessionValues` is how another framework module, the Auth
 * module, keeps a value of its own in a request's session: the stamp a
 * session was established under, and the record of a sign-in as another
 * user. It must take only the keys kept for such a module, so no module
 * reaches the session's own values, the CSRF token above all, or an
 * application's, and it must never write to a session that has already
 * been saved, where the value would be lost without a word.
 */

/**
 * The CSRF token the session holds, in the stored token's shape: 43
 * characters of base64url whose last one carries no unread bits, as
 * every token the framework makes does.
 */
const STORED_CSRF_TOKEN = `${"B".repeat(42)}A`;

/** The stamp the Auth module keeps, a UUID's text. */
const STORED_STAMP = "0190c3f4-8a51-7c2e-9b3d-5e6f7a8b9c0d";

type BuiltSession = {
    readonly session: RequestSession;
    readonly state: SessionState;
    readonly firstUses: () => number;
};

/** A request's session over a store holding `values`, counting the uses that mark its response. */
function sessionHolding(values: Readonly<Record<string, PlainDataValue>> = {}): BuiltSession
{
    let firstUses = 0;
    const state = new SessionState(values, () =>
    {
        firstUses += 1;
    });
    const session = new RequestSession(state, new SessionIdentity(null), {
        neverFlashedInputNameParts: [],
        neverFlashedInputNames: [],
        userIdType: SessionUserIdType.Bigint,
        userAgent: null,
        revokeOtherSessions: async () => 0,
    });

    return { session: session, state: state, firstUses: () => firstUses };
}

/** Each way a module reaches a value, called with `frameworkKey`. */
const EVERY_ACCESS: Readonly<Record<string, (session: RequestSession, frameworkKey: string) => unknown>> = {
    "read()": (session, frameworkKey) => FrameworkSessionValues.read(session, frameworkKey),
    "write()": (session, frameworkKey) => FrameworkSessionValues.write(session, frameworkKey, "written by a module"),
    "remove()": (session, frameworkKey) => FrameworkSessionValues.remove(session, frameworkKey),
};

describe("FrameworkSessionValues — the keys kept for another framework module", () =>
{
    test.each([
        ["the sessions-invalidated stamp", SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP, STORED_STAMP],
        ["the record of a sign-in as another user", SessionFrameworkKeys.AUTH_IMPERSONATION, { impersonatedUserId: 7, readOnly: true }],
    ])("%s is written, read back and removed, and is never among the application's values", (_label, frameworkKey, value) =>
    {
        const built = sessionHolding({ "cart.coupon": "SPRING" });

        FrameworkSessionValues.write(built.session, frameworkKey, value);

        expect(FrameworkSessionValues.read(built.session, frameworkKey)).toEqual(value);
        expect(built.session.all()).toEqual({ "cart.coupon": "SPRING" });

        FrameworkSessionValues.remove(built.session, frameworkKey);

        expect(FrameworkSessionValues.read(built.session, frameworkKey)).toBeUndefined();
    });

    test("a value read back is frozen, so a module cannot change it without the session knowing", () =>
    {
        const built = sessionHolding({ [SessionFrameworkKeys.AUTH_IMPERSONATION]: { impersonatedUserId: 7 } });

        expect(Object.isFrozen(FrameworkSessionValues.read(built.session, SessionFrameworkKeys.AUTH_IMPERSONATION))).toBe(true);
    });

    test("a session that holds none reads undefined", () =>
    {
        expect(FrameworkSessionValues.read(sessionHolding().session, SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP)).toBeUndefined();
    });

    test("the application's flush() leaves the value, and invalidating the session removes it", () =>
    {
        const built = sessionHolding({ [SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]: STORED_STAMP, "cart.coupon": "SPRING" });

        built.session.flush();

        expect(FrameworkSessionValues.read(built.session, SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP)).toBe(STORED_STAMP);

        built.session.invalidate();

        expect(FrameworkSessionValues.read(built.session, SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP)).toBeUndefined();
    });

    test("a write marks the response as one no shared cache may store, as any use of the session does", () =>
    {
        const built = sessionHolding();

        FrameworkSessionValues.write(built.session, SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP, STORED_STAMP);

        expect(built.firstUses()).toBe(1);
        expect(built.state.hasChanges).toBe(true);
    });

    test("a value a session cannot store is refused with SessionValueError naming the key, and nothing is written", () =>
    {
        const built = sessionHolding();
        const refusal = FailureCapture.thrown(
            () => FrameworkSessionValues.write(built.session, SessionFrameworkKeys.AUTH_IMPERSONATION, { endsAt: () => 0 }),
            SessionValueError
        );

        expect(refusal.storedKey).toBe(SessionFrameworkKeys.AUTH_IMPERSONATION);
        expect(FrameworkSessionValues.read(built.session, SessionFrameworkKeys.AUTH_IMPERSONATION)).toBeUndefined();
    });
});

describe("FrameworkSessionValues — a key that is not kept for another module", () =>
{
    const KEYS_NOT_KEPT_FOR_ANOTHER_MODULE: readonly (readonly [string, string])[] = [
        ["the session's own CSRF token", SessionFrameworkKeys.CSRF_TOKEN],
        ["the flashed input", SessionFrameworkKeys.OLD_INPUT],
        ["the flashed errors", SessionFrameworkKeys.ERRORS],
        ["the list of values flashed now", SessionFrameworkKeys.FLASHED_NOW],
        ["an application's key", "cart.coupon"],
        ["a framework-looking key no module was given", "$auth_unregistered"],
        ["a kept key in capitals", SessionFrameworkKeys.AUTH_IMPERSONATION.toUpperCase()],
        ["a kept key with a space after it", `${SessionFrameworkKeys.AUTH_IMPERSONATION} `],
        ["the empty string", ""],
    ];

    const EVERY_ACCESS_OF_EVERY_KEY = Object.entries(EVERY_ACCESS).flatMap(([accessName, access]) =>
        KEYS_NOT_KEPT_FOR_ANOTHER_MODULE.map(([keyLabel, frameworkKey]) => [accessName, keyLabel, frameworkKey, access] as const)
    );

    test.each(EVERY_ACCESS_OF_EVERY_KEY)("%s refuses %s, naming it, before the session is touched", (_accessName, _keyLabel, frameworkKey, access) =>
    {
        const built = sessionHolding({ [SessionFrameworkKeys.CSRF_TOKEN]: STORED_CSRF_TOKEN, "cart.coupon": "SPRING" });
        const refusal = FailureCapture.thrown(() => access(built.session, frameworkKey), Error);

        expect(refusal.message).toBe(
            `FrameworkSessionValues takes only a key SessionFrameworkKeys keeps for another framework module, and '${frameworkKey}' is not one.`
        );
        expect(built.state.csrfToken()).toBe(STORED_CSRF_TOKEN);
        expect(built.state.hasChanges).toBe(false);
        expect(built.firstUses()).toBe(0);
    });
});

describe("FrameworkSessionValues — a session that has been saved", () =>
{
    test.each(Object.entries(EVERY_ACCESS))("%s throws SessionClosedError, naming the framework's values, and writes nothing", (_accessName, access) =>
    {
        const built = sessionHolding({ [SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP]: STORED_STAMP });

        built.state.close();

        const refusal = FailureCapture.thrown(() => access(built.session, SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP), SessionClosedError);

        expect([refusal.code, refusal.member]).toEqual(["session-closed", "framework values"]);
        expect(built.state.hasChanges).toBe(false);
    });
});
