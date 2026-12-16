import { afterEach, describe, expect, test } from "bun:test";
import { HttpFrameworkModule } from "#voltis/modules/Http/HttpFrameworkModule";
import { ConfigRepository } from "#voltis/modules/Config/ConfigRepository";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "#voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import {
    flushTestLogger,
    installCapturingLogger,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";

/**
 * The two HSTS diagnostics `HttpFrameworkModule.boot()` emits on the Server
 * channel. Both are warnings, never errors — each names a configuration that
 * is syntactically valid but operationally self-defeating:
 *
 *   1. "HSTS can never fire": HSTS is enabled and `app.url` is https, but no
 *      trusted proxy can assert the request scheme (`trustedProxies` empty,
 *      or 'proto' excluded from `trustedHeaders`). Behind a TLS-terminating
 *      proxy `request.secure()` then stays false on every request, so the
 *      Strict-Transport-Security header is silently never emitted.
 *
 *   2. "preload preconditions unmet": `hsts.preload` is enabled but the
 *      policy misses the browser preload list's hard requirements
 *      (includeSubDomains plus a max-age of at least 31536000 seconds), so
 *      preload submission would reject the emitted header.
 *
 * Harness: a capturing logger replaces the global one around a real
 * `register()` + `boot()` pass (register() populates the policy and proxy
 * configuration fields boot()'s diagnostics read), and each assertion pins
 * the SPECIFIC warning by a phrase only that diagnostic emits — a warn
 * merely existing is never enough, and the negative cases prove the phrase
 * is genuinely absent rather than just unasserted.
 *
 * `boot()` validates `app.url` before any diagnostic runs, so every fixture
 * carries a well-formed URL.
 */

// A phrase only the "HSTS can never fire" diagnostic emits.
const HSTS_NEVER_FIRES_PHRASE = "Strict-Transport-Security will never be emitted";

// A phrase only the preload-preconditions diagnostic emits.
const PRELOAD_UNMET_PHRASE = "does not meet the preload list's requirements";

type BootScenario = {
    readonly appUrl: string;
    readonly trustedProxies: string;
    readonly trustedHeaders?: string;
    readonly securityHeaders?: unknown;
};

/**
 * Run a full register() + boot() pass for the scenario with a capturing
 * logger installed, and return every log record it produced. The capturing
 * logger is restored (and the queue flushed) before returning, so the
 * records snapshot is safe to assert on after the helper completes.
 */
async function bootAndCaptureLogRecords(scenario: BootScenario): Promise<readonly LogRecord[]>
{
    const repository = new ConfigRepository();

    // A valid maxBodySize keeps the earlier body-size validator in
    // register() satisfied so the boot reaches the diagnostics under test.
    const httpConfig: Record<string, unknown> = {
        maxBodySize: 16777216,
        trustedProxies: scenario.trustedProxies,
    };

    if (scenario.trustedHeaders !== undefined)
    {
        httpConfig["trustedHeaders"] = scenario.trustedHeaders;
    }

    if (scenario.securityHeaders !== undefined)
    {
        httpConfig["securityHeaders"] = scenario.securityHeaders;
    }

    repository.set("http", httpConfig);
    repository.set("app", { url: scenario.appUrl });
    installTestConfigRepository(repository);

    const { transport, restore } = installCapturingLogger();

    try
    {
        const container = createTestServiceContainer();
        const httpModule = new HttpFrameworkModule();

        // register() populates the security-headers policy and the
        // trusted-proxy configuration; boot() reads both to decide whether
        // each diagnostic fires — the same two-phase pass production runs.
        httpModule.register(container);
        httpModule.boot(container);

        await flushTestLogger();

        return [...transport.records()];
    }
    finally
    {
        restore();
    }
}

function serverWarningWasCaptured(records: readonly LogRecord[], phrase: string): boolean
{
    return records.some((record) =>
        record.channel === "Server"
        && record.level === LogLevel.WARN
        && record.message.includes(phrase));
}

afterEach(() => {
    clearGlobalConfigState();
});

describe("HttpFrameworkModule.boot() — the 'HSTS can never fire' warning", () => {
    test("fires with HSTS enabled (hsts: {}), an https app.url, and NO trusted proxies — nothing can ever assert the forwarded scheme", async () => {
        const records = await bootAndCaptureLogRecords({
            appUrl: "https://example.com",
            trustedProxies: "",
            securityHeaders: { hsts: {} },
        });

        expect(serverWarningWasCaptured(records, HSTS_NEVER_FIRES_PHRASE)).toBe(true);

        // Default preload is false, so the OTHER diagnostic must stay
        // silent — pinning that the captured warn is this one, not a
        // sibling that happens to mention HSTS.
        expect(serverWarningWasCaptured(records, PRELOAD_UNMET_PHRASE)).toBe(false);
    });

    test("fires when proxies ARE trusted but 'proto' is excluded from trustedHeaders — honouring only 'for' still leaves the scheme unassertable", async () => {
        const records = await bootAndCaptureLogRecords({
            appUrl: "https://example.com",
            trustedProxies: "127.0.0.1",
            trustedHeaders: "for",
            securityHeaders: { hsts: {} },
        });

        expect(serverWarningWasCaptured(records, HSTS_NEVER_FIRES_PHRASE)).toBe(true);
        expect(serverWarningWasCaptured(records, PRELOAD_UNMET_PHRASE)).toBe(false);
    });

    test("does NOT fire when a trusted proxy honours every forwarded header (trustedHeaders absent) with an https app.url — the forwarded-proto path exists", async () => {
        const records = await bootAndCaptureLogRecords({
            appUrl: "https://example.com",
            trustedProxies: "127.0.0.1",
            securityHeaders: { hsts: {} },
        });

        expect(serverWarningWasCaptured(records, HSTS_NEVER_FIRES_PHRASE)).toBe(false);
    });

    test("does NOT fire when app.url is plain http — an http app is not expected to emit HSTS, so there is nothing to warn about", async () => {
        const records = await bootAndCaptureLogRecords({
            appUrl: "http://example.com",
            trustedProxies: "",
            securityHeaders: { hsts: {} },
        });

        expect(serverWarningWasCaptured(records, HSTS_NEVER_FIRES_PHRASE)).toBe(false);
    });

    test("does NOT fire with no securityHeaders config at all — HSTS is opt-in, so an unconfigured app has nothing that could misfire", async () => {
        const records = await bootAndCaptureLogRecords({
            appUrl: "https://example.com",
            trustedProxies: "",
        });

        expect(serverWarningWasCaptured(records, HSTS_NEVER_FIRES_PHRASE)).toBe(false);
    });

    test("does NOT fire when hsts is disabled (hsts: false) even with an https app.url and no proxies — a deliberate opt-out is not a misconfiguration", async () => {
        const records = await bootAndCaptureLogRecords({
            appUrl: "https://example.com",
            trustedProxies: "",
            securityHeaders: { hsts: false },
        });

        expect(serverWarningWasCaptured(records, HSTS_NEVER_FIRES_PHRASE)).toBe(false);
    });
});

describe("HttpFrameworkModule.boot() — the HSTS preload-preconditions warning", () => {
    // Preload fixtures use an http app.url so the can-never-fire diagnostic
    // is structurally impossible — any captured HSTS warn can only be the
    // preload one, and the explicit absence assertion proves it.

    test("fires when preload is enabled without includeSubDomains — the preload list mandates subdomain coverage", async () => {
        const records = await bootAndCaptureLogRecords({
            appUrl: "http://example.com",
            trustedProxies: "",
            securityHeaders: { hsts: { preload: true, includeSubDomains: false } },
        });

        expect(serverWarningWasCaptured(records, PRELOAD_UNMET_PHRASE)).toBe(true);
        expect(serverWarningWasCaptured(records, HSTS_NEVER_FIRES_PHRASE)).toBe(false);
    });

    test("fires when preload is enabled with a max-age of 300 seconds — far below the preload list's one-year floor", async () => {
        const records = await bootAndCaptureLogRecords({
            appUrl: "http://example.com",
            trustedProxies: "",
            securityHeaders: { hsts: { preload: true, maxAgeSeconds: 300 } },
        });

        expect(serverWarningWasCaptured(records, PRELOAD_UNMET_PHRASE)).toBe(true);
        expect(serverWarningWasCaptured(records, HSTS_NEVER_FIRES_PHRASE)).toBe(false);
    });

    test("fires at the boundary: a max-age of 31535999 — one second under the one-year floor — still fails the preconditions", async () => {
        const records = await bootAndCaptureLogRecords({
            appUrl: "http://example.com",
            trustedProxies: "",
            securityHeaders: { hsts: { preload: true, includeSubDomains: true, maxAgeSeconds: 31_535_999 } },
        });

        expect(serverWarningWasCaptured(records, PRELOAD_UNMET_PHRASE)).toBe(true);
    });

    test("does NOT fire when preload's preconditions are met exactly: includeSubDomains true and a max-age of precisely 31536000 seconds", async () => {
        const records = await bootAndCaptureLogRecords({
            appUrl: "http://example.com",
            trustedProxies: "",
            securityHeaders: { hsts: { preload: true, includeSubDomains: true, maxAgeSeconds: 31_536_000 } },
        });

        expect(serverWarningWasCaptured(records, PRELOAD_UNMET_PHRASE)).toBe(false);
    });
});
