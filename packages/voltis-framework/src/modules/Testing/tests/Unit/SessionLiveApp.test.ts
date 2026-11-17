import { describe, expect, test } from "bun:test";

import { SessionLiveApp } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import type { SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";

/**
 * `SessionLiveApp.sessionCookieOf()` is how the assembled live suite
 * carries a session from one request to the next, so it must take the
 * session cookie's own pair and nothing else: not another cookie's, and
 * none of the cookie's attributes. Serving the app itself is exercised by
 * the Session module's live tier.
 */

/** An answer whose response set `setCookies`. */
function answerSetting(setCookies: readonly string[]): SessionLiveAnswer
{
    return { status: 200, headers: new Headers(), setCookies: setCookies, body: "" };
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
