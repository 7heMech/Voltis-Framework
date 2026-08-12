import { afterEach, describe, expect, test } from "bun:test";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { HttpFrameworkModule } from "@voltis/modules/Http/HttpFrameworkModule";
import { InvalidSecurityHeadersConfigError } from "@voltis/modules/Http/Config/InvalidSecurityHeadersConfigError";
import { SecurityHeaderStamper } from "@voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { XFrameOption } from "@voltis/modules/Http/SecurityHeaders/Enums/XFrameOption";
import { ReferrerPolicy } from "@voltis/modules/Http/SecurityHeaders/Enums/ReferrerPolicy";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * Boot-time validation of the OPTIONAL `http.securityHeaders` block through
 * the REAL `HttpFrameworkModule.register()` path. The block nests inside the
 * already-required `config/http.ts` (like `cookies` and `streaming`), so it
 * introduces no new required boot file — but a present-and-malformed value
 * must fail the boot with {@link InvalidSecurityHeadersConfigError} rather
 * than silently weaken every response at runtime.
 *
 * Scope: this suite proves the register() seam — that the normaliser runs
 * inside register(), that its failures abort the boot, and that a clean
 * normalisation lands a {@link SecurityHeaderStamper} on the container. The
 * normaliser's FULL per-key rejection matrix is owned by the
 * `SecurityHeadersConfigurationNormaliser` unit suite; only one
 * representative case per validator family (enum membership, the
 * header-injection guard, the safe-integer bound) is driven through here.
 *
 * Harness mirrors the maxBodySize / bracketExpansion / streaming validation
 * suites: install a hand-built config repository, drive `register()`
 * directly on a fresh test container.
 */

// The container's `has` / `resolve` accept the class as a lookup token; the
// production code registers it via this exact cast, so the test mirrors it
// rather than reaching past the public API.
const SECURITY_HEADER_STAMPER_TOKEN =
    SecurityHeaderStamper as unknown as ServiceConstructor<SecurityHeaderStamper>;

function registerWithSecurityHeaders(securityHeaders: unknown): ServiceContainer
{
    const repository = new ConfigRepository();

    // A valid maxBodySize is required by an EARLIER validator in register(),
    // so every securityHeaders fixture must carry one or the body-size check
    // fires first and masks the security-headers path under test.
    const httpConfig: Record<string, unknown> = { maxBodySize: 16777216, trustedProxies: "" };

    if (securityHeaders !== undefined)
    {
        httpConfig["securityHeaders"] = securityHeaders;
    }

    repository.set("http", httpConfig);
    installTestConfigRepository(repository);

    const container = createTestServiceContainer();
    new HttpFrameworkModule().register(container);

    return container;
}

afterEach(() => {
    clearGlobalConfigState();
});

describe("HttpFrameworkModule.register() — http.securityHeaders validation fails the boot", () => {
    describe("representative rejections — one per validator family", () => {
        test("a non-object securityHeaders block (false) fails the boot — the block's own shape check, pinned by the bare securityHeaders source key rather than any per-key one", () => {
            // `securityHeaders: false` is the natural guess for switching the
            // whole feature off, because every key INSIDE the block accepts
            // `false`. Reaching register() with it must abort the boot: every
            // property read on a non-object yields undefined, so a tolerated
            // block would boot a fully-hardened policy the author believed
            // they had disabled — the silent opposite of their intent.
            const build = (): void =>
            {
                registerWithSecurityHeaders(false);
            };

            expect(build).toThrow(InvalidSecurityHeadersConfigError);
            // The BLOCK's source key, with no `.<key>` suffix — proof the
            // block-shape validator fired rather than a per-key sibling.
            expect(build).toThrow("The 'http.securityHeaders' config value");
            expect(build).toThrow("must be an options object");
            // The message must point at where `false` genuinely belongs.
            expect(build).toThrow("disable individual headers with false (or null) on their own keys");
            expect(build).toThrow("but got false.");
        });

        test("a case-mangled enum spelling ('sameorigin') for frameOptions fails the boot — the X-Frame-Options domain is the exact spec spellings, pinned by the frameOptions source key", () => {
            const build = (): void =>
            {
                registerWithSecurityHeaders({ frameOptions: "sameorigin" });
            };

            expect(build).toThrow(InvalidSecurityHeadersConfigError);
            // Pins WHICH validator fired: the frameOptions enum-membership
            // check, not any of the block's sibling key validators.
            expect(build).toThrow("The 'http.securityHeaders.frameOptions' config value");
            expect(build).toThrow("must be false, null, 'DENY', or 'SAMEORIGIN'");
            expect(build).toThrow("but got 'sameorigin'.");
        });

        test("a CSP policy string carrying CRLF fails the boot — the header-injection guard, pinned by the contentSecurityPolicy.policy source key and the header-safe requirement", () => {
            // Escape sequences keep the test file plain-text; the charCodeAt
            // pins guarantee the fixture genuinely carries the raw CR and LF
            // bytes the guard exists to reject.
            const injectionPolicy = "default-src 'self'\r\nSet-Cookie: x=1";
            expect(injectionPolicy.charCodeAt(18)).toBe(13); // CR
            expect(injectionPolicy.charCodeAt(19)).toBe(10); // LF

            const build = (): void =>
            {
                registerWithSecurityHeaders({ contentSecurityPolicy: { policy: injectionPolicy } });
            };

            expect(build).toThrow(InvalidSecurityHeadersConfigError);
            // The policy-string validator, not the sibling options-object
            // shape check (which names the parent contentSecurityPolicy key).
            expect(build).toThrow("The 'http.securityHeaders.contentSecurityPolicy.policy' config value");
            expect(build).toThrow("must be a non-empty header-safe string (visible ASCII, with spaces and tabs only between visible characters)");
        });

        test("an hsts maxAgeSeconds of 1e21 fails the boot — integer-looking but beyond safe-integer precision, pinned by the hsts.maxAgeSeconds source key and the safe-integer requirement", () => {
            // Number.isInteger(1e21) is true, so a bare integer check would
            // pass this value while it stringifies to exponential notation on
            // the wire. The validator's Number.isSafeInteger bound is what
            // must fire here.
            const build = (): void =>
            {
                registerWithSecurityHeaders({ hsts: { maxAgeSeconds: 1e21 } });
            };

            expect(build).toThrow(InvalidSecurityHeadersConfigError);
            expect(build).toThrow("The 'http.securityHeaders.hsts.maxAgeSeconds' config value");
            expect(build).toThrow("must be a non-negative safe integer number of seconds");
            expect(build).toThrow("but got 1e+21.");
        });
    });

    describe("error identity — the class contract as thrown from the register() path", () => {
        test("the thrown error carries the minification-safe identity: instanceof Error, stable code, instance name, and static displayName", () => {
            let thrown: unknown;

            try
            {
                registerWithSecurityHeaders({ frameOptions: "sameorigin" });
            }
            catch (error)
            {
                thrown = error;
            }

            expect(thrown).toBeInstanceOf(InvalidSecurityHeadersConfigError);
            expect(thrown).toBeInstanceOf(Error);

            const securityHeadersError = thrown as InvalidSecurityHeadersConfigError;
            expect(securityHeadersError.code).toBe("http-invalid-security-headers-config");
            expect(securityHeadersError.name).toBe("InvalidSecurityHeadersConfigError");
            expect(InvalidSecurityHeadersConfigError.displayName).toBe("InvalidSecurityHeadersConfigError");
        });
    });

    describe("acceptance", () => {
        test("an entirely absent securityHeaders block registers cleanly — the defaults need no config at all", () => {
            expect(() => registerWithSecurityHeaders(undefined)).not.toThrow();
        });

        test("a present but empty securityHeaders block registers cleanly — every key is individually optional", () => {
            expect(() => registerWithSecurityHeaders({})).not.toThrow();
        });

        test("every key set to false registers cleanly — the full per-header opt-out is a valid configuration, not a malformed one", () => {
            expect(() => registerWithSecurityHeaders({
                contentTypeOptions: false,
                frameOptions: false,
                referrerPolicy: false,
                xssProtection: false,
                hsts: false,
                contentSecurityPolicy: false,
                permissionsPolicy: false,
            })).not.toThrow();
        });

        test("a full valid block registers cleanly, with enum REFERENCES (XFrameOption.Deny / ReferrerPolicy.NoReferrer) accepted exactly like their literal spellings", () => {
            // Passing the const-object references is the reference-first
            // wiring shape userland is steered towards — they must flow
            // through the enum-membership validators untouched.
            expect(() => registerWithSecurityHeaders({
                contentTypeOptions: "nosniff",
                frameOptions: XFrameOption.Deny,
                referrerPolicy: ReferrerPolicy.NoReferrer,
                xssProtection: "0",
                hsts: { maxAgeSeconds: 63_072_000, includeSubDomains: true, preload: false },
                contentSecurityPolicy: { policy: "default-src 'self'", reportOnly: true },
                permissionsPolicy: "camera=(), microphone=()",
            })).not.toThrow();
        });
    });

    describe("container registration", () => {
        test("registers a SecurityHeaderStamper under the minification-safe typeName 'SecurityHeaderStamper' — both the constructor token and the string typeName resolve", () => {
            const container = registerWithSecurityHeaders(undefined);

            // The constructor-identity lookup is what the server uses to
            // thread the stamper into the kernel and its own transport exits.
            expect(container.has(SECURITY_HEADER_STAMPER_TOKEN)).toBe(true);

            // The explicit "SecurityHeaderStamper" typeName is the
            // minification-safe key the registration is REQUIRED to carry — a
            // missing or mismatched literal would survive the constructor
            // check above but break under an identifier-mangling production
            // build. Pinning it here fails loud if the third argument to
            // registerFrameworkSingleton ever drifts.
            expect(container.has("SecurityHeaderStamper")).toBe(true);
        });

        test("the registered token resolves to a real SecurityHeaderStamper instance, not merely a recorded binding", async () => {
            const container = registerWithSecurityHeaders(undefined);

            const stamper = await container.resolve<SecurityHeaderStamper>(SECURITY_HEADER_STAMPER_TOKEN);

            expect(stamper).toBeInstanceOf(SecurityHeaderStamper);
        });
    });
});
