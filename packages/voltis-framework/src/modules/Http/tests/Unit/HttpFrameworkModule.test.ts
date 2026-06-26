import { afterEach, describe, expect, test } from "bun:test";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { HttpFrameworkModule } from "@voltis/modules/Http/HttpFrameworkModule";
import { HttpConfigMissingError } from "@voltis/modules/Http/Config/HttpConfigMissingError";
import { InvalidBodySizeLimitError } from "@voltis/modules/Http/Config/InvalidBodySizeLimitError";
import { InvalidApplicationUrlError } from "@voltis/modules/Http/Url/InvalidApplicationUrlError";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Boot-time validation of the `http` config namespace. `config/http.ts`
 * is a required file and `maxBodySize` is its one required VALUE — the
 * number forwarded to `Bun.serve`'s transport ceiling and enforced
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
