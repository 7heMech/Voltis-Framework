import { afterEach, describe, expect, test } from "bun:test";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import { HttpFrameworkModule } from "#voltis/modules/Http/HttpFrameworkModule";
import { HttpConfigMissingError } from "#voltis/modules/Http/Config/HttpConfigMissingError";
import { InvalidBodySizeLimitError } from "#voltis/modules/Http/Config/InvalidBodySizeLimitError";
import { InvalidApplicationUrlError } from "#voltis/modules/Http/Url/InvalidApplicationUrlError";
import { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { InvalidExpansionLimitError } from "#voltis/modules/Http/Config/InvalidExpansionLimitError";
import { InvalidJsonBodyLimitError } from "#voltis/modules/Http/Config/InvalidJsonBodyLimitError";
import { MalformedInputException } from "#voltis/modules/Http/Exceptions/MalformedInputException";
import { JsonBodyShapeGuard } from "#voltis/modules/Http/Inputs/JsonBodyShapeGuard";
import { InvalidRequestIdConfigError } from "#voltis/modules/Http/RequestId/Errors/InvalidRequestIdConfigError";
import { RequestIdPolicy } from "#voltis/modules/Http/RequestId/RequestIdPolicy";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { installCapturingLogger, warningsCapturedBy } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import {
    MaxNestingDepthExceededError,
    MaxFieldCountExceededError,
} from "#voltis/modules/Utilities/BracketKeyExpander/Errors/KeyExpansionError";
import { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Boot-time validation of the `http` config namespace. `config/http.ts`
 * is a required file and `maxBodySize` is its one required VALUE — the
 * number that sets `Bun.serve`'s transport ceiling and is enforced
 * per-request by the kernel. These tests pin the fail-loud contract:
 * a missing FILE is `HttpConfigMissingError`, while a present file with
 * a missing or malformed `maxBodySize` is `InvalidBodySizeLimitError` —
 * two distinct failures with two distinct, actionable messages.
 */
function registerWithHttpConfig(httpConfig: unknown): void
{
    const repository = new ConfigRepository();

    if (httpConfig !== undefined)
    {
        repository.set("http", httpConfig);
    }

    installTestConfigRepository(repository);
    new HttpFrameworkModule().register(createTestServiceContainer());
}

afterEach(() => {
    clearGlobalConfigState();
});

describe("HttpFrameworkModule.register() — http.maxBodySize validation", () => {
    describe("rejections", () => {
        test("a missing 'http' namespace entirely throws HttpConfigMissingError — the whole-file failure, not the value failure", () => {
            expect(() => registerWithHttpConfig(undefined)).toThrow(HttpConfigMissingError);
            expect(() => registerWithHttpConfig(undefined)).toThrow("config/http.ts");
        });

        test("an http namespace without maxBodySize throws InvalidBodySizeLimitError naming the key and the undefined value", () => {
            expect(() => registerWithHttpConfig({ trustedProxies: "" })).toThrow(InvalidBodySizeLimitError);
            expect(() => registerWithHttpConfig({ trustedProxies: "" })).toThrow(
                "The 'http.maxBodySize' config value must be a positive whole number of bytes"
            );
            expect(() => registerWithHttpConfig({ trustedProxies: "" })).toThrow("but got undefined");
        });

        test.each([
            ["zero", 0],
            ["a negative byte count", -1],
            ["a fractional byte count", 1.5],
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
        ])("rejects %s with InvalidBodySizeLimitError at boot, never deferring to request time — and the rejection comes from the maxBodySize config validator", (_label, invalidMaxBodySize) => {
            expect(() => registerWithHttpConfig({ maxBodySize: invalidMaxBodySize }))
                .toThrow(InvalidBodySizeLimitError);
            // Pins WHICH validator fired: the 'http.maxBodySize' config
            // check, not the route-override variant (whose message names
            // ".maxBodySize(...)") nor some unrelated path that happens to
            // throw the same error class.
            expect(() => registerWithHttpConfig({ maxBodySize: invalidMaxBodySize }))
                .toThrow("The 'http.maxBodySize' config value must be a positive whole number of bytes");
        });

        test("rejects a numeric STRING — env coercion owns string-to-number conversion, config must arrive typed", () => {
            expect(() => registerWithHttpConfig({ maxBodySize: "16777216" })).toThrow(InvalidBodySizeLimitError);
            expect(() => registerWithHttpConfig({ maxBodySize: "16777216" })).toThrow("but got '16777216'");
        });
    });

    describe("acceptance", () => {
        test("a positive whole maxBodySize registers cleanly and the trusted-proxy resolver lands on the container", () => {
            const repository = new ConfigRepository();
            repository.set("http", { maxBodySize: 16777216, trustedProxies: "" });
            installTestConfigRepository(repository);

            const container = createTestServiceContainer();
            new HttpFrameworkModule().register(container);

            const resolverConstructor =
                ForwardedHeaderResolver as unknown as ServiceConstructor<ForwardedHeaderResolver>;
            expect(container.has(resolverConstructor)).toBe(true);
        });

        test("a 1-byte limit is valid — the floor is 'positive', not a framework-imposed minimum", () => {
            expect(() => registerWithHttpConfig({ maxBodySize: 1 })).not.toThrow();
        });
    });
});

/**
 * Boot-time validation of `app.url` — the request-independent base every
 * absolute URL is built against. `boot()` validates it eagerly so a missing or
 * malformed value fails at boot, not later on the first redirect / signed-URL
 * request. The empty string is the explicit opt-out for an app that builds no
 * absolute URLs. These pin three distinct outcomes — unset, malformed, and
 * accepted — each with its own actionable message.
 *
 * `boot()` validates app.url BEFORE its trusted-proxy warnings, and those
 * warnings are guarded by a register()-populated field that is null here, so
 * these tests drive `boot()` directly with only the `app` namespace configured.
 */
function bootWithAppConfig(appConfig: unknown): void
{
    const repository = new ConfigRepository();

    if (appConfig !== undefined)
    {
        repository.set("app", appConfig);
    }

    installTestConfigRepository(repository);
    new HttpFrameworkModule().boot(createTestServiceContainer());
}

describe("HttpFrameworkModule.boot() — app.url validation", () => {
    describe("rejections", () => {
        test("a present app namespace WITHOUT a url throws InvalidApplicationUrlError as unset — the missing-key path, distinct from the malformed path", () => {
            expect(() => bootWithAppConfig({ name: "x" })).toThrow(InvalidApplicationUrlError);
            expect(() => bootWithAppConfig({ name: "x" })).toThrow("'app.url' is not set");
        });

        test("an entirely absent app namespace also throws the unset error", () => {
            expect(() => bootWithAppConfig(undefined)).toThrow(InvalidApplicationUrlError);
            expect(() => bootWithAppConfig(undefined)).toThrow("'app.url' is not set");
        });

        test.each([
            ["a host with no scheme", "example.com"],
            ["a typo'd scheme", "htp://example.com"],
            ["a non-http(s) scheme", "ftp://example.com"],
            ["a scheme with no host", "https:"],
            ["a relative path", "/dashboard"],
            ["arbitrary text", "not a url"],
        ])("rejects %s with InvalidApplicationUrlError — the malformed path, naming it as not a valid absolute URL (not the unset path)", (_label, malformedUrl) => {
            // Pins WHICH branch fired: the format check (message "not a valid
            // absolute URL"), not the presence check (message "is not set").
            expect(() => bootWithAppConfig({ url: malformedUrl })).toThrow(InvalidApplicationUrlError);
            expect(() => bootWithAppConfig({ url: malformedUrl })).toThrow("is not a valid absolute URL");
        });
    });

    describe("acceptance", () => {
        test("the empty string is the explicit opt-out and boots cleanly", () => {
            expect(() => bootWithAppConfig({ url: "" })).not.toThrow();
        });

        test.each([
            ["a plain https URL", "https://example.com"],
            ["an http URL with a port", "http://127.0.0.1:80"],
            ["a URL carrying a base path", "https://example.com/app"],
        ])("accepts %s", (_label, validUrl) => {
            expect(() => bootWithAppConfig({ url: validUrl })).not.toThrow();
        });
    });
});

/**
 * Boot-time wiring + validation of the `http.bracketExpansion` block. `register()` always registers
 * a {@link BracketKeyExpander} framework singleton (the kernel arms it onto each request so
 * `user[name]` / `tags[]` form & query keys expand into nested objects / arrays). The two optional
 * tuning limits — `maxDepth` and `maxFields` — are validated EAGERLY: a present value that is not a
 * positive whole number must fail the boot via {@link InvalidExpansionLimitError} rather than
 * silently weaken input parsing at the first request; an absent value falls back to the engine's own
 * secure default (16 / 1000) rather than a duplicated constant.
 *
 * These tests prove three things the maxBodySize/proxy/cookie suites above do not:
 *   1. the singleton is always registered, with default limits when unconfigured;
 *   2. configured limits actually REACH the registered instance (asserted by exercising the
 *      resolved expander's own depth / field guards — config → limits → behaviour, end to end);
 *   3. each limit has its OWN validator that fires for its OWN key (pinned by the offending key the
 *      error names), so a bad `maxDepth` cannot be mistaken for a bad `maxFields` and vice versa.
 */
function registerWithHttpConfigReturningContainer(httpConfig: unknown): ReturnType<typeof createTestServiceContainer>
{
    const repository = new ConfigRepository();

    if (httpConfig !== undefined)
    {
        repository.set("http", httpConfig);
    }

    installTestConfigRepository(repository);

    const container = createTestServiceContainer();
    new HttpFrameworkModule().register(container);

    return container;
}

// A `maxBodySize` is required by an earlier validator in register(), so every bracketExpansion
// fixture must carry a valid one or the body-size check fires first and masks the path under test.
function httpConfigWithExpansion(bracketExpansion: unknown): Record<string, unknown>
{
    return { maxBodySize: 16777216, trustedProxies: "", bracketExpansion };
}

describe("HttpFrameworkModule.register() — bracket-key expander registration & validation", () => {
    describe("registration", () => {
        test("with NO bracketExpansion block, a BracketKeyExpander singleton is still registered with the engine's default limits", async () => {
            const repository = new ConfigRepository();
            repository.set("http", { maxBodySize: 16777216, trustedProxies: "" });
            installTestConfigRepository(repository);

            const container = createTestServiceContainer();
            new HttpFrameworkModule().register(container);

            expect(container.has(BracketKeyExpander)).toBe(true);

            const expander = await container.resolve(BracketKeyExpander);
            expect(expander).toBeInstanceOf(BracketKeyExpander);

            // The default ceilings (maxDepth 16, maxFields 1000) must be in force: a 16-segment key
            // and 1000 entries pass, proving register() did not silently clamp the unconfigured
            // expander to something tighter.
            const sixteenSegmentKey = `a${"[b]".repeat(15)}`; // a + 15 nestings = 16 segments
            expect(() => expander.expand([[sixteenSegmentKey, "v"]])).not.toThrow();

            const oneThousandEntries: Array<[string, unknown]> = Array.from(
                { length: 1000 },
                (_unused, index) => [`field${index}`, "v"] as [string, unknown]
            );
            expect(() => expander.expand(oneThousandEntries)).not.toThrow();
        });
    });

    describe("configured limits reach the resolved instance", () => {
        test("with { maxDepth: 3, maxFields: 5 }, the RESOLVED expander enforces a depth of 3 — a 4-segment key throws MaxNestingDepthExceededError naming the offending key and counts", async () => {
            const container = registerWithHttpConfigReturningContainer(
                httpConfigWithExpansion({ maxDepth: 3, maxFields: 5 })
            );

            const expander = await container.resolve(BracketKeyExpander);

            // 3 segments (a, b, c) is exactly at the ceiling and must pass.
            expect(() => expander.expand([["a[b][c]", "v"]])).not.toThrow();

            // 4 segments (a, b, c, d) is one over — proving the config maxDepth reached the instance.
            const fourSegmentKey = "a[b][c][d]";
            let thrown: unknown;
            try
            {
                expander.expand([[fourSegmentKey, "v"]]);
            }
            catch (error)
            {
                thrown = error;
            }

            // Pin the SPECIFIC guard: not just "something threw" but the nesting-depth guard, with
            // the offending key, its measured depth (4), and the configured ceiling (3) — which only
            // line up if config.maxDepth === 3 was threaded through register() into the singleton.
            expect(thrown).toBeInstanceOf(MaxNestingDepthExceededError);
            const depthError = thrown as MaxNestingDepthExceededError;
            expect(depthError.key).toBe(fourSegmentKey);
            expect(depthError.depth).toBe(4);
            expect(depthError.maxDepth).toBe(3);
            expect(depthError.message).toContain(`exceeding the maximum of 3`);
        });

        test("with { maxDepth: 3, maxFields: 5 }, the RESOLVED expander enforces a field cap of 5 — a 6th entry throws MaxFieldCountExceededError carrying the configured cap", async () => {
            const container = registerWithHttpConfigReturningContainer(
                httpConfigWithExpansion({ maxDepth: 3, maxFields: 5 })
            );

            const expander = await container.resolve(BracketKeyExpander);

            // Five entries sit exactly on the cap and must pass.
            const fiveEntries: Array<[string, unknown]> = Array.from(
                { length: 5 },
                (_unused, index) => [`field${index}`, "v"] as [string, unknown]
            );
            expect(() => expander.expand(fiveEntries)).not.toThrow();

            // The sixth entry tips over — proving config maxFields (5) reached the instance.
            const sixEntries: Array<[string, unknown]> = Array.from(
                { length: 6 },
                (_unused, index) => [`field${index}`, "v"] as [string, unknown]
            );

            let thrown: unknown;
            try
            {
                expander.expand(sixEntries);
            }
            catch (error)
            {
                thrown = error;
            }

            // Pin the breadth guard specifically, and that the cap it names is the configured 5.
            expect(thrown).toBeInstanceOf(MaxFieldCountExceededError);
            const fieldError = thrown as MaxFieldCountExceededError;
            expect(fieldError.maxFields).toBe(5);
            expect(fieldError.message).toContain("maximum of 5 fields");
        });

        test("a partial block with only { maxFields: 2 } applies that field cap while maxDepth falls back to the engine default (16) — absent keys are not coerced to a tighter limit", async () => {
            const container = registerWithHttpConfigReturningContainer(
                httpConfigWithExpansion({ maxFields: 2 })
            );

            const expander = await container.resolve(BracketKeyExpander);

            // maxDepth fell back to the default 16: a deep single-entry key still expands. A
            // single entry also stays under the configured field cap of 2, so depth is the only
            // thing under test here.
            const deepKey = `a${"[b]".repeat(15)}`; // 16 segments — the default ceiling
            expect(() => expander.expand([[deepKey, "v"]])).not.toThrow();

            // The configured field cap of 2 is live: a third entry throws.
            const threeEntries: Array<[string, unknown]> = [
                ["a", "1"],
                ["b", "2"],
                ["c", "3"],
            ];

            let thrown: unknown;
            try
            {
                expander.expand(threeEntries);
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(MaxFieldCountExceededError);
            expect((thrown as MaxFieldCountExceededError).maxFields).toBe(2);
        });
    });

    describe("maxDepth validation — fail-loud at boot", () => {
        // Each case pairs the bad maxDepth with a VALID maxFields (5) so ONLY the maxDepth validator
        // can fire. The assertions pin InvalidExpansionLimitError AND that it names the maxDepth key
        // — if the field validator fired instead it would name 'maxFields' and the test would fail.
        test.each([
            ["zero", 0, "0"],
            ["a negative depth", -1, "-1"],
            ["a fractional depth", 1.5, "1.5"],
            ["NaN", Number.NaN, "NaN"],
            ["positive Infinity", Number.POSITIVE_INFINITY, "Infinity"],
        ])("rejects %s for maxDepth with InvalidExpansionLimitError naming 'http.bracketExpansion.maxDepth' and the offending value", (_label, badDepth, renderedValue) => {
            const build = () => registerWithHttpConfigReturningContainer(
                httpConfigWithExpansion({ maxDepth: badDepth, maxFields: 5 })
            );

            expect(build).toThrow(InvalidExpansionLimitError);
            expect(build).toThrow("'http.bracketExpansion.maxDepth'");
            expect(build).toThrow(`but got ${renderedValue}.`);
        });

        test("rejects a numeric STRING for maxDepth — config must arrive typed, env coercion owns string-to-number — and the offending value is single-quoted", () => {
            const build = () => registerWithHttpConfigReturningContainer(
                httpConfigWithExpansion({ maxDepth: "8", maxFields: 5 })
            );

            expect(build).toThrow(InvalidExpansionLimitError);
            expect(build).toThrow("'http.bracketExpansion.maxDepth'");
            // A string offender is rendered single-quoted by describeValue, distinguishing it from
            // the numeric path.
            expect(build).toThrow("but got '8'.");
        });
    });

    describe("maxFields validation — fail-loud at boot", () => {
        // Mirror image: each bad maxFields is paired with a VALID maxDepth (3) so only the maxFields
        // validator can fire, and the message must name the maxFields key — not maxDepth.
        test.each([
            ["zero", 0, "0"],
            ["a negative count", -1, "-1"],
            ["a fractional count", 2.5, "2.5"],
            ["NaN", Number.NaN, "NaN"],
            ["positive Infinity", Number.POSITIVE_INFINITY, "Infinity"],
        ])("rejects %s for maxFields with InvalidExpansionLimitError naming 'http.bracketExpansion.maxFields' and the offending value", (_label, badFields, renderedValue) => {
            const build = () => registerWithHttpConfigReturningContainer(
                httpConfigWithExpansion({ maxDepth: 3, maxFields: badFields })
            );

            expect(build).toThrow(InvalidExpansionLimitError);
            expect(build).toThrow("'http.bracketExpansion.maxFields'");
            expect(build).toThrow(`but got ${renderedValue}.`);
        });
    });
});

/**
 * Direct construction of {@link InvalidExpansionLimitError} pins its public contract independently
 * of the register() call site: the minification-safe identity (`displayName` + `name`), the stable
 * `code`, and the exact message template — including how the offending value is rendered (a string
 * is single-quoted; a number / null / NaN goes through `String()`). The HTTP-config validator above
 * relies on this message shape, so the template is part of the public surface, not an internal
 * detail.
 */
/**
 * The `http.requestId` block: `register()` reads it into the
 * {@link RequestIdPolicy} the server threads into each request and the
 * kernel, and `boot()` checks it against the logger's own setting.
 *
 * The two settings live in different config files on purpose: the HTTP
 * block decides whether a request has an id and where clients are shown
 * it, and `logging.processors.requestId` decides whether log records
 * carry it (it covers a queue job's records as well). They still depend
 * on each other: an id shown to a client is only useful if the logs
 * carry it, so `boot()` warns when an application shows ids it does not
 * log.
 */
async function resolveRequestIdPolicy(requestIdBlock: unknown): Promise<RequestIdPolicy>
{
    const httpConfig: Record<string, unknown> = { maxBodySize: 16777216, trustedProxies: "" };

    if (requestIdBlock !== undefined)
    {
        httpConfig.requestId = requestIdBlock;
    }

    const container = registerWithHttpConfigReturningContainer(httpConfig);

    return await container.resolve(RequestIdPolicy as unknown as ServiceConstructor<RequestIdPolicy>);
}

/**
 * The warnings `boot()` logs about request ids for an application with
 * the given `http.requestId` block and `logging.processors.requestId`
 * setting (`undefined` leaves the setting out, as most apps do).
 */
async function requestIdWarningsAtBoot(requestIdBlock: unknown, loggingProcessorSetting: boolean | undefined): Promise<readonly string[]>
{
    const capture = installCapturingLogger();

    try
    {
        const repository = new ConfigRepository();

        repository.set("http", { maxBodySize: 16777216, trustedProxies: "", requestId: requestIdBlock });
        repository.set("app", { url: "" });

        if (loggingProcessorSetting !== undefined)
        {
            repository.set("logging", { processors: { requestId: loggingProcessorSetting } });
        }

        installTestConfigRepository(repository);

        const module = new HttpFrameworkModule();
        const container = createTestServiceContainer();

        module.register(container);
        module.boot(container);

        return (await warningsCapturedBy(capture.transport))
            .map((warning) => warning.message)
            .filter((message) => message.includes("Request ids"));
    }
    finally
    {
        capture.restore();
    }
}

describe("HttpFrameworkModule — the http.requestId block", () => {
    describe("register()", () => {
        test("with no block, registers the standard policy: every request has an id, shown in both places", async () => {
            const policy = await resolveRequestIdPolicy(undefined);

            expect([policy.assignsIds, policy.sendsResponseHeader, policy.showsIdOnErrorResponses]).toEqual([true, true, true]);
        });

        test("a configured block reaches the registered policy the server resolves", async () => {
            const policy = await resolveRequestIdPolicy({ responseHeader: false });

            expect([policy.assignsIds, policy.sendsResponseHeader, policy.showsIdOnErrorResponses]).toEqual([true, false, true]);
        });

        test("a block that cannot be read fails the boot here, naming the setting — never at the first request", () => {
            expect(() => registerWithHttpConfig({ maxBodySize: 16777216, trustedProxies: "", requestId: { enabled: "false" } }))
                .toThrow(InvalidRequestIdConfigError);
            expect(() => registerWithHttpConfig({ maxBodySize: 16777216, trustedProxies: "", requestId: { enabled: "false" } }))
                .toThrow("'enabled' must be true or false, but got \"false\".");
        });
    });

    describe("boot() — ids shown to clients but kept off log records", () => {
        test("warns once, naming both settings, when the header and error responses show an id no log record carries", async () => {
            const warnings = await requestIdWarningsAtBoot({}, false);

            expect(warnings).toHaveLength(1);
            expect(warnings[0]).toContain("'logging.processors.requestId' is off");
            expect(warnings[0]).toContain("'http.requestId.responseHeader'");
            expect(warnings[0]).toContain("'http.requestId.errorResponses'");
        });

        test.each([
            ["only the response header shows the id", { errorResponses: false }],
            ["only error responses show the id", { responseHeader: false }],
        ])("warns when %s — one place is enough for a visitor to quote an id the logs cannot answer", async (_, requestIdBlock) => {
            expect(await requestIdWarningsAtBoot(requestIdBlock, false)).toHaveLength(1);
        });

        test.each([
            ["the logger's setting is left out, which is on", {}, undefined],
            ["the logger's setting is on", {}, true],
            ["no id is shown to clients, so there is nothing to look up", { responseHeader: false, errorResponses: false }, false],
            ["requests are given no id at all", { enabled: false }, false],
        ])("does not warn when %s", async (_, requestIdBlock, loggingProcessorSetting) => {
            expect(await requestIdWarningsAtBoot(requestIdBlock, loggingProcessorSetting)).toEqual([]);
        });

        test("the warning is a warning — the boot goes on, since sending the id to a client that logs it itself is a real use", async () => {
            const capture = installCapturingLogger();

            try
            {
                const repository = new ConfigRepository();

                repository.set("http", { maxBodySize: 16777216, trustedProxies: "" });
                repository.set("app", { url: "" });
                repository.set("logging", { processors: { requestId: false } });
                installTestConfigRepository(repository);

                const module = new HttpFrameworkModule();
                const container = createTestServiceContainer();

                module.register(container);

                expect(() => module.boot(container)).not.toThrow();
                expect((await warningsCapturedBy(capture.transport)).length).toBeGreaterThan(0);
                expect(capture.transport.records().every((record) => record.level <= LogLevel.WARN)).toBe(true);
            }
            finally
            {
                capture.restore();
            }
        });
    });
});

describe("InvalidExpansionLimitError — class contract", () => {
    test("carries the minification-safe identity: static displayName, instance name, and a stable code", () => {
        const error = new InvalidExpansionLimitError("The 'http.bracketExpansion.maxDepth' config value", 0);

        expect(InvalidExpansionLimitError.displayName).toBe("InvalidExpansionLimitError");
        expect(error.name).toBe("InvalidExpansionLimitError");
        expect(error.code).toBe("http-invalid-expansion-limit");
        expect(error).toBeInstanceOf(Error);
    });

    test("single-quotes a STRING offending value so it is visibly distinguishable from a numeric one", () => {
        const error = new InvalidExpansionLimitError("The 'http.bracketExpansion.maxFields' config value", "abc");

        expect(error.message).toBe(
            "The 'http.bracketExpansion.maxFields' config value must be a positive whole number — but got 'abc'."
        );
    });

    test.each([
        ["zero", 0, "0"],
        ["a negative number", -1, "-1"],
        ["a fractional number", 1.5, "1.5"],
        ["null", null, "null"],
        ["NaN", Number.NaN, "NaN"],
    ])("renders %s through String() (no quotes) in the message", (_label, offendingValue, rendered) => {
        const error = new InvalidExpansionLimitError("The 'http.bracketExpansion.maxDepth' config value", offendingValue);

        expect(error.message).toBe(
            `The 'http.bracketExpansion.maxDepth' config value must be a positive whole number — but got ${rendered}.`
        );
    });

    test("preserves a supplied cause for diagnostic chaining", () => {
        const underlying = new Error("root cause");
        const error = new InvalidExpansionLimitError("The 'http.bracketExpansion.maxDepth' config value", 0, { cause: underlying });

        expect(error.cause).toBe(underlying);
    });
});

/**
 * The `http.jsonBody` block. `register()` always registers a
 * {@link JsonBodyShapeGuard}, which the kernel threads into each request
 * so a JSON body is held to the limits as soon as it is parsed. A limit
 * given must be a positive whole number no larger than the largest safe
 * integer, or the boot fails, naming the setting; a limit left out takes
 * the guard's default. The cases exercise the registered guard, so they
 * show the configured limits reach it.
 */
function httpConfigWithJsonBody(jsonBody: unknown): Record<string, unknown>
{
    return { maxBodySize: 16777216, trustedProxies: "", jsonBody };
}

async function registeredJsonBodyGuard(httpConfig: Record<string, unknown>): Promise<JsonBodyShapeGuard>
{
    return await registerWithHttpConfigReturningContainer(httpConfig).resolve(JsonBodyShapeGuard);
}

/** `depth` arrays nested one inside another. */
function nestedArrays(depth: number): unknown
{
    let value: unknown = 1;

    for (let level = 0; level < depth; level += 1)
    {
        value = [value];
    }

    return value;
}

describe("HttpFrameworkModule.register() — the JSON body guard's registration and validation", () => {
    test("with no jsonBody block, the guard is registered with the default limits", async () => {
        const guard = await registeredJsonBodyGuard({ maxBodySize: 16777216, trustedProxies: "" });

        expect(() => guard.refuseOversizedShape(nestedArrays(JsonBodyShapeGuard.DEFAULT_MAX_DEPTH))).not.toThrow();
        expect(() => guard.refuseOversizedShape(nestedArrays(JsonBodyShapeGuard.DEFAULT_MAX_DEPTH + 1))).toThrow(MalformedInputException);
    });

    test("configured limits reach the registered guard, each on its own", async () => {
        const guard = await registeredJsonBodyGuard(httpConfigWithJsonBody({ maxDepth: 2, maxValues: 4 }));

        expect(() => guard.refuseOversizedShape(nestedArrays(2))).not.toThrow();
        expect(() => guard.refuseOversizedShape(nestedArrays(3))).toThrow("'http.jsonBody.maxDepth'");
        expect(() => guard.refuseOversizedShape([1, 2, 3])).not.toThrow();
        expect(() => guard.refuseOversizedShape([1, 2, 3, 4])).toThrow("'http.jsonBody.maxValues'");
    });

    test("a limit left out takes its default while the other is configured", async () => {
        const guard = await registeredJsonBodyGuard(httpConfigWithJsonBody({ maxValues: 4 }));

        expect(() => guard.refuseOversizedShape(nestedArrays(3))).not.toThrow();
    });

    describe.each(["maxDepth", "maxValues"])("%s validation, which fails the boot", (limitName) => {
        test.each([
            ["zero", 0, "0"],
            ["a negative number", -1, "-1"],
            ["a fraction", 1.5, "1.5"],
            ["NaN", Number.NaN, "NaN"],
            ["Infinity", Number.POSITIVE_INFINITY, "Infinity"],
            ["a number past the largest safe integer", 2 ** 53, "9007199254740992"],
            ["a number written as text", "64", "the text '64'"],
            ["null", null, "null"],
        ])("refuses %s with InvalidJsonBodyLimitError naming the setting and the value", (_label, badValue, renderedValue) => {
            const build = () => registerWithHttpConfigReturningContainer(httpConfigWithJsonBody({ [limitName]: badValue }));

            expect(build).toThrow(InvalidJsonBodyLimitError);
            expect(build).toThrow(`The 'http.jsonBody.${limitName}' setting in config/http.ts must be a positive whole number no larger than 9007199254740991, and was given ${renderedValue}.`);
        });

        test("accepts the largest safe integer, the edge of a whole number counted exactly", async () => {
            const guard = await registeredJsonBodyGuard(httpConfigWithJsonBody({ [limitName]: Number.MAX_SAFE_INTEGER }));

            expect(guard).toBeInstanceOf(JsonBodyShapeGuard);
        });
    });

    test("InvalidJsonBodyLimitError carries its code, its name and the setting and value it was given", () => {
        const error = new InvalidJsonBodyLimitError("http.jsonBody.maxDepth", 0);

        expect(error.code).toBe("http-invalid-json-body-limit");
        expect(error.name).toBe("InvalidJsonBodyLimitError");
        expect(InvalidJsonBodyLimitError.displayName).toBe("InvalidJsonBodyLimitError");
        expect(error.settingName).toBe("http.jsonBody.maxDepth");
        expect(error.offendingValue).toBe(0);
    });
});
