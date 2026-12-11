import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ReferringPagePolicy } from "#voltis/modules/Http/ReferringPagePolicy";
import { ReferrerPolicy } from "#voltis/modules/Http/SecurityHeaders/Enums/ReferrerPolicy";
import { testRequest } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { flushTestLogger, installCapturingLogger, warningsCapturedBy } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * What the application's own `Referrer-Policy` lets a browser say about
 * the page a request came from. Under three of the policies a browser
 * leaves the path out of the `Referer`, even between the application's
 * own pages, so `back()` cannot know the page. The warning about that is
 * logged by the instance the server builds, once for its life, and only
 * when a redirect back is affected.
 */

/** One `Referrer-Policy` value, and whether a browser following it leaves the path out for the application's own pages. */
type PolicyCase = { readonly policy: string; readonly hidesOwnPaths: boolean };

const POLICY_CASES: readonly PolicyCase[] = [
    { policy: ReferrerPolicy.NoReferrer, hidesOwnPaths: true },
    { policy: ReferrerPolicy.Origin, hidesOwnPaths: true },
    { policy: ReferrerPolicy.StrictOrigin, hidesOwnPaths: true },
    { policy: ReferrerPolicy.NoReferrerWhenDowngrade, hidesOwnPaths: false },
    { policy: ReferrerPolicy.OriginWhenCrossOrigin, hidesOwnPaths: false },
    { policy: ReferrerPolicy.SameOrigin, hidesOwnPaths: false },
    { policy: ReferrerPolicy.StrictOriginWhenCrossOrigin, hidesOwnPaths: false },
    { policy: ReferrerPolicy.UnsafeUrl, hidesOwnPaths: false },
];

const WARNING_SENTENCE = "context.redirect.back() could not tell which page a request came from";

function postTo(path: string): ReturnType<typeof testRequest>
{
    return testRequest(new Request(`http://app.test${path}`, { method: "POST" }));
}

describe("ReferringPagePolicy", () =>
{
    let transport: CapturingTransport;
    let restoreLogger: () => void;

    beforeEach(() =>
    {
        const capture = installCapturingLogger();

        transport = capture.transport;
        restoreLogger = capture.restore;
    });

    afterEach(() =>
    {
        restoreLogger();
    });

    describe("which policies hide the application's own paths", () =>
    {
        test("every value the specification defines is classified here, so a new one cannot go unclassified", () =>
        {
            expect(POLICY_CASES.map((policyCase) => policyCase.policy).toSorted()).toEqual(Object.values(ReferrerPolicy).toSorted());
        });

        test.each([...POLICY_CASES])("$policy: hidesOwnPaths is $hidesOwnPaths", ({ policy, hidesOwnPaths }) =>
        {
            expect(new ReferringPagePolicy(policy).hidesOwnPaths).toBe(hidesOwnPaths);
        });

        test("with the header turned off the browser's own default applies, which keeps the path for the application's own pages", () =>
        {
            expect(new ReferringPagePolicy(null).hidesOwnPaths).toBe(false);
        });
    });

    describe("the warning", () =>
    {
        test("building an instance logs nothing, whatever the policy, so nothing is logged as the server starts", async () =>
        {
            for (const policyCase of POLICY_CASES)
            {
                new ReferringPagePolicy(policyCase.policy);
            }

            await flushTestLogger();

            expect(transport.records()).toEqual([]);
        });

        test("is logged on HTTP the first time, naming the setting, its value and the request", async () =>
        {
            new ReferringPagePolicy(ReferrerPolicy.Origin).warnThatBackHadNoPage(postTo("/subscribe"));

            const warnings = await warningsCapturedBy(transport);

            expect(warnings).toHaveLength(1);
            expect(warnings[0]?.message).toContain(WARNING_SENTENCE);
            expect(warnings[0]?.message).toContain("'http.securityHeaders.referrerPolicy' is 'origin'");
            expect(warnings[0]?.context).toEqual({ method: "POST", path: "/subscribe", referrerPolicy: "origin" });
            expect(transport.records().map((record) => record.channel)).toEqual(["HTTP"]);
        });

        test("is logged once for the instance, however many redirects are affected after the first", async () =>
        {
            const policy = new ReferringPagePolicy(ReferrerPolicy.NoReferrer);

            policy.warnThatBackHadNoPage(postTo("/one"));
            policy.warnThatBackHadNoPage(postTo("/two"));
            policy.warnThatBackHadNoPage(postTo("/three"));

            const warnings = await warningsCapturedBy(transport);

            expect(warnings.map((warning) => warning.context)).toEqual([{ method: "POST", path: "/one", referrerPolicy: "no-referrer" }]);
        });

        test("a second instance, as a restarted server builds, warns again", async () =>
        {
            new ReferringPagePolicy(ReferrerPolicy.StrictOrigin).warnThatBackHadNoPage(postTo("/one"));
            new ReferringPagePolicy(ReferrerPolicy.StrictOrigin).warnThatBackHadNoPage(postTo("/two"));

            const warnings = await warningsCapturedBy(transport);

            expect(warnings.map((warning) => warning.context)).toEqual([
                { method: "POST", path: "/one", referrerPolicy: "strict-origin" },
                { method: "POST", path: "/two", referrerPolicy: "strict-origin" },
            ]);
        });
    });
});
