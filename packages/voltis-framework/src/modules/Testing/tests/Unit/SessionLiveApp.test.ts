import { describe, expect, test } from "bun:test";

import { SessionLiveApp } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import type { SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * What the live suites read off an answer of a served app.
 * `SessionLiveApp.sessionCookieOf()` is how the assembled live suite
 * carries a session from one request to the next, so it must take the
 * session cookie's own pair and nothing else: not another cookie's, and
 * none of the cookie's attributes. `errorCodeOf()` names the refusal a
 * case pins, and `withoutRequestId()` is how two answers are compared
 * whole, so it must drop the request's id and nothing else. Serving the
 * app itself is exercised by the Session module's live tier.
 */

/** An answer whose response set `setCookies`. */
function answerSetting(setCookies: readonly string[]): SessionLiveAnswer
{
    return { status: 200, headers: new Headers(), setCookies: setCookies, body: "" };
}

/** An answer of `status` with `body`, setting no cookie. */
function answerWith(status: number, body: string): SessionLiveAnswer
{
    return { status: status, headers: new Headers(), setCookies: [], body: body };
}

describe("SessionLiveApp.sessionCookieOf()", () =>
{
    test("it takes the session cookie's name and value, without its attributes, from among other cookies", () =>
    {
        const answer = answerSetting(["theme=dark; Path=/", "user_session=encrypted.value; Path=/; HttpOnly; SameSite=Lax"]);

        expect(SessionLiveApp.sessionCookieOf(answer)).toBe("user_session=encrypted.value");
    });

    test("an answer that set no session cookie gives null, even when it set a cookie whose name starts the same", () =>
    {
        expect(SessionLiveApp.sessionCookieOf(answerSetting(["user_sessions=other; Path=/"]))).toBeNull();
        expect(SessionLiveApp.sessionCookieOf(answerSetting([]))).toBeNull();
    });
});

describe("SessionLiveApp.errorCodeOf()", () =>
{
    test("it reads the code a JSON error answer carries", () =>
    {
        expect(SessionLiveApp.errorCodeOf(answerWith(403, JSON.stringify({ code: "csrf_token_mismatch", message: "403 Forbidden" })))).toBe("csrf_token_mismatch");
    });

    test.each([
        ["a body that names no code", JSON.stringify({ user: null })],
        ["a body that is not an object", JSON.stringify(["csrf_token_mismatch"])],
        ["a body of null", "null"],
    ])("it answers null for %s", (_label, body) =>
    {
        expect(SessionLiveApp.errorCodeOf(answerWith(200, body))).toBeNull();
    });
});

describe("SessionLiveApp.withoutRequestId()", () =>
{
    test("it drops the request's id from a JSON body and keeps every other field, so two refusals of two requests compare equal", () =>
    {
        const first = answerWith(422, JSON.stringify({ code: "validation_failed", errors: { email: ["Wrong."] }, requestId: "first-request" }));
        const second = answerWith(422, JSON.stringify({ code: "validation_failed", errors: { email: ["Wrong."] }, requestId: "second-request" }));

        expect(SessionLiveApp.withoutRequestId(first)).toEqual({ status: 422, body: { code: "validation_failed", errors: { email: ["Wrong."] } } });
        expect(SessionLiveApp.withoutRequestId(first)).toEqual(SessionLiveApp.withoutRequestId(second));
    });

    test("two answers that differ in anything but the request's id still differ", () =>
    {
        const refusal = answerWith(422, JSON.stringify({ code: "validation_failed", requestId: "one" }));
        const otherStatus = answerWith(429, JSON.stringify({ code: "validation_failed", requestId: "two" }));
        const otherBody = answerWith(422, JSON.stringify({ code: "too_many_attempts", requestId: "three" }));

        expect(SessionLiveApp.withoutRequestId(refusal)).not.toEqual(SessionLiveApp.withoutRequestId(otherStatus));
        expect(SessionLiveApp.withoutRequestId(refusal)).not.toEqual(SessionLiveApp.withoutRequestId(otherBody));
    });

    test("an answer with no body is read as a null body, and a body that is not an object is kept as it is", () =>
    {
        expect(SessionLiveApp.withoutRequestId(answerWith(204, ""))).toEqual({ status: 204, body: null });
        expect(SessionLiveApp.withoutRequestId(answerWith(200, JSON.stringify(["requestId"])))).toEqual({ status: 200, body: ["requestId"] });
    });
});
