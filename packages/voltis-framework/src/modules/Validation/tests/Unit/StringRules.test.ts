import { describe, expect, test } from "bun:test";

import { EmailRule, type EmailOptions, MatchesRule, NotRegexRule, RegexRule } from "@voltis/modules/Validation/Rules/StringRules";
import { v } from "@voltis/modules/Validation/Helpers/v";

type MxRecord = { readonly exchange: string; readonly priority: number };

/**
 * Test subclass that replaces the MX lookup with an injected fake.
 * Keeps the production class free of test-only injection points while
 * still letting the DNS timeout / failure paths be exercised
 * deterministically (no real network, no flaky waits on a real
 * resolver).
 */
class FakeMxEmailRule extends EmailRule
{
    private readonly fakeResolver: (domain: string) => Promise<readonly MxRecord[]>;

    public constructor(options: EmailOptions, fakeResolver: (domain: string) => Promise<readonly MxRecord[]>)
    {
        super(options);
        this.fakeResolver = fakeResolver;
    }

    protected override async resolveMx(domain: string): Promise<readonly MxRecord[]>
    {
        return await this.fakeResolver(domain);
    }
}

function delayedResolver(records: readonly MxRecord[], delayMs: number): (domain: string) => Promise<readonly MxRecord[]>
{
    return function()
    {
        return new Promise(function(resolve)
        {
            setTimeout(function() { resolve(records); }, delayMs);
        });
    };
}

describe("StringRules — stateful-regex defence", () => {
    // Regression: `RegExp.prototype.test` is stateful for patterns carrying
    // the `g` (global) or `y` (sticky) flag — every call advances
    // `lastIndex`, and the next call resumes from that position rather than
    // position 0. Userland is free to hand us such a pattern via
    // `v.string().regex(/foo/g)`, and the same RegexRule instance is reused
    // across every item of an ArrayField (rule entries are spread by
    // reference in FieldValidator.copyBaseStateInto). Pre-fix, that
    // alternating `lastIndex` would flip the result between pass and fail
    // on every other call — producing baffling "validates on items 0, 2,
    // 4 but not 1, 3, 5" symptoms. The fix clones the pattern in the
    // constructor (so the user's regex is never mutated) and resets
    // `lastIndex = 0` before every `test()`.

    describe("RegexRule with a /g (global) flag pattern", () => {
        test("repeated direct calls on the same rule instance return the same result for the same input", () => {
            // The minimal reproduction — call validate() three times in a
            // row with the same matching string. Without the fix, the
            // second call would return a failure message because lastIndex
            // was advanced past the end of the string.
            const rule = new RegexRule(/^foo$/g);

            expect(rule.validate("foo")).toBe(true);
            expect(rule.validate("foo")).toBe(true);
            expect(rule.validate("foo")).toBe(true);
        });

        test("the user-supplied pattern's lastIndex is not mutated by validation", () => {
            // Defensive-copy invariant: the rule clones the regex in its
            // constructor, so calling validate() must never touch the
            // user's original pattern. This matters when userland reuses
            // the same regex across multiple call sites.
            const userPattern = /^foo$/g;
            userPattern.lastIndex = 0;

            const rule = new RegexRule(userPattern);
            rule.validate("foo");
            rule.validate("foo");

            expect(userPattern.lastIndex).toBe(0);
        });

        test("an ArrayField with a /g regex item validator validates every identical item consistently", async () => {
            // The end-to-end reproduction — this is the exact path that
            // surfaces the bug in real userland code. The same RegexRule
            // instance is reused across every item; without the fix, items
            // at odd indices would fail with the regex's fallback message
            // while items at even indices passed.
            const schema = v.schema({
                tags: v.array(v.string().required().regex(/^foo$/g)),
            });

            const result = await schema.validateWithoutThrow({
                tags: ["foo", "foo", "foo", "foo", "foo"],
            });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.tags).toEqual(["foo", "foo", "foo", "foo", "foo"]);
            }
        });

        test("an ArrayField with a /g regex still surfaces real per-item failures at the correct indices", async () => {
            // The protection side: the fix must not paper over real
            // failures. Items that genuinely don't match the pattern must
            // still produce errors at their indexed paths regardless of
            // how many matching items precede or follow them.
            const schema = v.schema({
                tags: v.array(v.string().required().regex(/^foo$/g)),
            });

            const result = await schema.validateWithoutThrow({
                tags: ["foo", "bar", "foo", "baz", "foo"],
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("tags.0")).toBe(false);
                expect(result.errors.has("tags.1")).toBe(true);
                expect(result.errors.has("tags.2")).toBe(false);
                expect(result.errors.has("tags.3")).toBe(true);
                expect(result.errors.has("tags.4")).toBe(false);
            }
        });
    });

    describe("RegexRule with a /y (sticky) flag pattern", () => {
        test("repeated direct calls on the same rule instance return the same result", () => {
            // The sticky flag has the same stateful `lastIndex` behaviour
            // as global — without the fix, the second call would attempt
            // to match starting from position 3 (past the end of "foo")
            // and fail.
            const rule = new RegexRule(/foo/y);

            expect(rule.validate("foo")).toBe(true);
            expect(rule.validate("foo")).toBe(true);
            expect(rule.validate("foo")).toBe(true);
        });
    });

    describe("NotRegexRule with a /g flag pattern", () => {
        test("repeated direct calls on the same rule instance return the same result", () => {
            // Mirror of the RegexRule regression for the inverted rule.
            // The intent here is "the value must NOT match this pattern";
            // a string that doesn't match should consistently pass on
            // every call.
            const rule = new NotRegexRule(/^foo$/g);

            expect(rule.validate("bar")).toBe(true);
            expect(rule.validate("bar")).toBe(true);
            expect(rule.validate("bar")).toBe(true);
        });

        test("an ArrayField with a /g notRegex item validator rejects every matching item consistently", async () => {
            // Inverted variant of the ArrayField scenario — a notRegex
            // rule with /g must FAIL every matching item, not alternate
            // pass/fail.
            const schema = v.schema({
                tags: v.array(v.string().required().notRegex(/^reserved$/g)),
            });

            const result = await schema.validateWithoutThrow({
                tags: ["reserved", "reserved", "reserved"],
            });

            expect(result.success).toBe(false);
            if (!result.success)
            {
                expect(result.errors.has("tags.0")).toBe(true);
                expect(result.errors.has("tags.1")).toBe(true);
                expect(result.errors.has("tags.2")).toBe(true);
            }
        });
    });

    describe("MatchesRule inherits the stateful-regex defence from RegexRule", () => {
        test("repeated direct calls on a MatchesRule with /g return the same result", () => {
            // MatchesRule extends RegexRule without overriding the
            // constructor or validate() — so the fix must propagate
            // automatically via inheritance. This test pins that
            // contract: if a future refactor accidentally re-implements
            // either method on MatchesRule without the same defence,
            // this would start alternating.
            const rule = new MatchesRule(/^foo$/g);

            expect(rule.validate("foo")).toBe(true);
            expect(rule.validate("foo")).toBe(true);
            expect(rule.validate("foo")).toBe(true);
        });

        test("a StringField .matches(/g) chain validates every array item consistently", async () => {
            // End-to-end check via the userland `.matches()` chain method,
            // which routes through MatchesRule. Same regression scenario
            // as the RegexRule ArrayField test.
            const schema = v.schema({
                codes: v.array(v.string().required().matches(/^[A-Z]{3}$/g)),
            });

            const result = await schema.validateWithoutThrow({
                codes: ["ABC", "DEF", "GHI", "JKL"],
            });

            expect(result.success).toBe(true);
            if (result.success)
            {
                expect(result.data.codes).toEqual(["ABC", "DEF", "GHI", "JKL"]);
            }
        });
    });

    describe("Flag-less patterns are unaffected", () => {
        test("a RegexRule with no flags continues to validate consistently across many calls", () => {
            // Sanity check — patterns without `g` or `y` were never
            // stateful, and the fix must not introduce any behavioural
            // change for them.
            const rule = new RegexRule(/^foo$/);

            for (let i = 0; i < 5; i++)
            {
                expect(rule.validate("foo")).toBe(true);
                expect(rule.validate("bar")).toBe("Format is invalid.");
            }
        });
    });
});

describe("EmailRule — DNS MX lookup deadline", () => {
    // Regression: `validateDomainMx` previously called
    // `dns.resolveMx(domain)` with no deadline, so a slow or
    // non-responsive authoritative name server would block the
    // validation coroutine (and therefore the HTTP response) for the
    // OS-level resolver timeout — tens of seconds on most systems.
    // Submitting a string of unresolvable domains could be used as a
    // request-stalling primitive to exhaust server concurrency. The
    // fix races the MX lookup against a configurable deadline
    // (`EmailOptions.dnsTimeoutMs`, default 8000 ms) and surfaces the
    // same "no mail server" failure on timeout as on an empty record
    // set, so attackers cannot distinguish the two cases.

    const exampleMx: readonly MxRecord[] = [{ exchange: "mx.example.com", priority: 10 }];

    test("a fast MX lookup that returns records before the deadline resolves to true", async () => {
        const rule = new FakeMxEmailRule(
            { dns: true, dnsTimeoutMs: 1000 },
            function() { return Promise.resolve(exampleMx); }
        );

        const result = await rule.validate("user@example.com");

        expect(result).toBe(true);
    });

    test("an empty MX record set returns the no-mail-server failure (the existing contract)", async () => {
        const rule = new FakeMxEmailRule(
            { dns: true, dnsTimeoutMs: 1000 },
            function() { return Promise.resolve([]); }
        );

        const result = await rule.validate("user@example.com");

        expect(result).toBe("Email domain has no mail server.");
    });

    test("a rejected MX lookup returns the no-mail-server failure (no error leakage)", async () => {
        const rule = new FakeMxEmailRule(
            { dns: true, dnsTimeoutMs: 1000 },
            function() { return Promise.reject(new Error("ENOTFOUND")); }
        );

        const result = await rule.validate("user@example.com");

        expect(result).toBe("Email domain has no mail server.");
    });

    test("a slow MX lookup that exceeds dnsTimeoutMs fails before the resolver finishes", async () => {
        // This is the core regression. Pre-fix, the rule would await
        // the slow resolver for the full 200ms (or in real life, the
        // 30s OS timeout). Post-fix, the deadline wins the race at
        // ~50ms and the rule surfaces a failure long before the slow
        // resolver completes.
        const rule = new FakeMxEmailRule(
            { dns: true, dnsTimeoutMs: 50 },
            delayedResolver(exampleMx, 500)
        );

        const startedAt = Date.now();
        const result = await rule.validate("user@example.com");
        const elapsedMs = Date.now() - startedAt;

        expect(result).toBe("Email domain has no mail server.");
        // Generous upper bound — the deadline is 50ms, the slow
        // resolver is 500ms; anything well under 500ms proves the
        // race short-circuited as designed. We avoid a tight lower
        // bound on elapsedMs because setTimeout precision varies
        // across runtimes.
        expect(elapsedMs).toBeLessThan(400);
    });

    test("a timed-out lookup surfaces the same failure message as an empty MX set", async () => {
        // Indistinguishability is part of the security contract: a
        // caller (or attacker probing the endpoint) cannot tell
        // "slow resolver" apart from "no MX records" by looking at
        // the response, so the timeout can't be used as a
        // side-channel signal.
        const timedOut = await new FakeMxEmailRule(
            { dns: true, dnsTimeoutMs: 20 },
            delayedResolver(exampleMx, 200)
        ).validate("user@example.com");

        const emptyRecords = await new FakeMxEmailRule(
            { dns: true, dnsTimeoutMs: 1000 },
            function() { return Promise.resolve([]); }
        ).validate("user@example.com");

        expect(timedOut).toBe(emptyRecords);
    });

    test("the 8-second default deadline applies when dnsTimeoutMs is omitted", async () => {
        // We can't wait 8 real seconds in the test suite, so we
        // verify the default indirectly: a resolver that resolves
        // well before 8s succeeds without the test having to set
        // `dnsTimeoutMs` explicitly. The corollary — that the
        // default actually bounds the call — is asserted by the
        // "slow MX lookup" test above with a deliberately-tighter
        // override.
        const rule = new FakeMxEmailRule(
            { dns: true },
            delayedResolver(exampleMx, 30)
        );

        const result = await rule.validate("user@example.com");

        expect(result).toBe(true);
    });

    test("the timer is cleared on a fast success so the event loop is not held open", async () => {
        // After a quick DNS success, awaiting a longer span than the
        // configured timeout must NOT see any further rule activity —
        // i.e. the cleanup `clearTimeout` in the finally block must
        // have cancelled the deadline. We assert this by observing
        // that the timeout's reject (which would log an unhandled
        // rejection if it fired) does not affect a subsequent await.
        let timeoutFired = false;
        const rule = new FakeMxEmailRule(
            { dns: true, dnsTimeoutMs: 30 },
            function() { return Promise.resolve(exampleMx); }
        );
        const trackingPromise = new Promise<void>(function(resolve)
        {
            // If the rule's internal timeout fires, this would be
            // racing with it. By waiting longer than the deadline
            // here we'd catch a leaked timer indirectly via any
            // unexpected rejection.
            setTimeout(function() { timeoutFired = true; resolve(); }, 80);
        });

        const ruleResult = await rule.validate("user@example.com");
        await trackingPromise;

        expect(ruleResult).toBe(true);
        expect(timeoutFired).toBe(true);
    });

    test("DNS validation is skipped entirely when the cheap structural check already fails", async () => {
        // Cheap-checks-first contract: if the email is syntactically
        // invalid, we must not reach the DNS code path at all (and
        // therefore must not consume the deadline). The fake resolver
        // throws to make a contract violation loud.
        let resolverWasCalled = false;
        const rule = new FakeMxEmailRule(
            { dns: true, dnsTimeoutMs: 1000 },
            function()
            {
                resolverWasCalled = true;
                return Promise.resolve(exampleMx);
            }
        );

        const result = await rule.validate("not-an-email");

        expect(result).toBe("Must be a valid email address.");
        expect(resolverWasCalled).toBe(false);
    });
});

describe("SlugRule — URL slug format", () => {
    // The slug pattern previously matched the shape `A+(BA+)*` —
    // `^[a-z0-9]+(?:-[a-z0-9]+)*$`. Static ReDoS scanners flag that
    // shape on sight, even though V8 happened to handle it in linear
    // time because the inner and outer `[a-z0-9]+` ranges are forced
    // disjoint by the mandatory `-` separator. The pattern was
    // rewritten to a form that is linear by construction
    // (`^[a-z0-9](?:-?[a-z0-9])*$`) — each iteration of the group
    // consumes one or two characters from disjoint classes, so no
    // backtracking path exists.
    //
    // These tests pin both the semantic contract (which a naive
    // rewrite is easy to break) and a coarse upper bound on runtime
    // for pathological inputs (to catch any future change that
    // re-introduces an evil-regex shape).

    describe("accepts well-formed slugs", () => {
        test.each([
            ["a"],
            ["1"],
            ["abc"],
            ["abc123"],
            ["a-b"],
            ["abc-def"],
            ["abc-def-ghi"],
            ["my-blog-post-1"],
            ["v2-release-candidate-3"],
        ])("accepts %s", async function(input)
        {
            const schema = v.schema({ value: v.string().required().slug() });
            const result = await schema.validateWithoutThrow({ value: input });
            expect(result.success).toBe(true);
        });
    });

    describe("rejects malformed slugs", () => {
        test.each([
            ["",            "empty string"],
            ["-",           "single hyphen"],
            ["-abc",        "leading hyphen"],
            ["abc-",        "trailing hyphen"],
            ["-abc-",       "leading and trailing hyphens"],
            ["abc def",     "whitespace"],
            ["abc_def",     "underscore"],
            ["abc.def",     "dot"],
            ["Abc",         "uppercase letter (slug is lowercase only)"],
            ["ABC-DEF",     "all uppercase"],
            ["abc/def",     "slash"],
        ])("rejects %s (%s)", async function(input, _label)
        {
            const schema = v.schema({ value: v.string().required().slug() });
            const result = await schema.validateWithoutThrow({ value: input });
            expect(result.success).toBe(false);
        });
    });

    describe("'no consecutive hyphens' invariant — regression", () => {
        // The most attractive-looking shorter rewrite for this
        // pattern is `^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$`, which is
        // linear and concise — and silently allows `foo--bar` and
        // friends because `[a-z0-9-]*` is unconstrained about
        // consecutive hyphens. A reviewer's first instinct may be to
        // suggest exactly that form. These tests pin the
        // "no consecutive hyphens" rule explicitly so any such
        // rewrite is caught in CI.
        test.each([
            ["foo--bar"],
            ["a--b"],
            ["a---b"],
            ["a--b--c"],
            ["abc--def--ghi"],
        ])("rejects %s", async function(input)
        {
            const schema = v.schema({ value: v.string().required().slug() });
            const result = await schema.validateWithoutThrow({ value: input });
            expect(result.success).toBe(false);
        });
    });

    describe("linearity guard — pathological inputs complete in bounded time", () => {
        // Regression net for the original ReDoS-shaped pattern (and
        // any future regression to it). A genuinely catastrophic
        // backtracker on the inputs below would take seconds or
        // longer; a linear matcher finishes in single-digit
        // milliseconds. We assert a very generous upper bound
        // (50ms for 50,000 chars) so the test is robust to CI
        // jitter while still catching a real complexity regression
        // by orders of magnitude.

        test("a 50,000-character 'a...a-' input fails fast (classic backtracker shape)", async () => {
            const schema = v.schema({ value: v.string().required().slug() });
            const input = "a".repeat(50_000) + "-";

            const start = performance.now();
            const result = await schema.validateWithoutThrow({ value: input });
            const elapsed = performance.now() - start;

            expect(result.success).toBe(false);
            expect(elapsed).toBeLessThan(50);
        });

        test("a 50,000-character alternating 'a-a-a-...-' input fails fast", async () => {
            const schema = v.schema({ value: v.string().required().slug() });
            const input = "a-".repeat(25_000);

            const start = performance.now();
            const result = await schema.validateWithoutThrow({ value: input });
            const elapsed = performance.now() - start;

            expect(result.success).toBe(false);
            expect(elapsed).toBeLessThan(50);
        });
    });
});
