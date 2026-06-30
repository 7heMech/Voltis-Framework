import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { afterEach, describe, expect, test } from "bun:test";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import { HttpFrameworkModule } from "@voltis/modules/Http/HttpFrameworkModule";
import { Context } from "@voltis/modules/Http/Context";
import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { ConfigRepository } from "@voltis/modules/Config/ConfigRepository";
import {
    clearGlobalConfigState,
    installTestConfigRepository,
} from "@voltis/modules/Testing/Internal/Config/ConfigTestHelpers";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * The cookie-registration seam of `HttpFrameworkModule.register()`. The module
 * builds a `CookieManager` from the (optional) `http.cookies` block, collapses
 * the `secure: "auto"` policy against the app environment AT REGISTER TIME (the
 * only place the environment is known), and registers the manager as a
 * framework singleton under the explicit `typeName` `"CookieManager"`.
 *
 * These tests drive that seam end-to-end: they register the module against a
 * config repository, resolve the registered manager back out of the container,
 * and flush a real cookie through it onto a real `Context.response` — then read
 * the emitted `Set-Cookie` header to observe the resolved policy. A plain cookie
 * is used throughout so no `Lockbox` / encryption setup is required: `.plain()`
 * writes its value verbatim, exercising the attribute-resolution and flush path
 * without any crypto.
 */

// The container's `has` / `resolve` accept the class as a lookup token; the
// production code registers it via this exact cast, so the test mirrors it
// rather than reaching past the public API.
const COOKIE_MANAGER_TOKEN = CookieManager as unknown as ServiceConstructor<CookieManager>;

function registerWith(httpConfig: unknown, appConfig?: unknown): ServiceContainer
{
    const repository = new ConfigRepository();
    repository.set("http", httpConfig);

    if (appConfig !== undefined)
    {
        repository.set("app", appConfig);
    }

    installTestConfigRepository(repository);

    const container = createTestServiceContainer();
    new HttpFrameworkModule().register(container);

    return container;
}

/**
 * Flush a single queued cookie through the given manager onto a fresh response
 * and return its emitted `Set-Cookie` header. The `Context` is built the way the
 * framework's own tests build one — `testContext(new Request(...))` with no
 * connection options — so this exercises the real outbound flush path.
 */
async function flushOneCookie(manager: CookieManager, cookie: Cookie): Promise<string>
{
    const context = testContext(new Request("http://localhost/"));
    context.response.cookie(cookie);

    await manager.flush(context);

    const setCookieHeaders = context.response.headers.getSetCookie();

    expect(setCookieHeaders).toHaveLength(1);

    return setCookieHeaders[0] as string;
}

afterEach(() => {
    clearGlobalConfigState();
});

describe("HttpFrameworkModule.register() — CookieManager registration", () => {
    test("registers a CookieManager under the minification-safe typeName 'CookieManager' — both the constructor token and the string typeName resolve", () => {
        const container = registerWith({ maxBodySize: 16777216 });

        // The constructor-identity lookup is what the server and kernel use to
        // thread the manager onto the request / response hot path.
        expect(container.has(COOKIE_MANAGER_TOKEN)).toBe(true);

        // The explicit "CookieManager" typeName is the minification-safe key the
        // registration is REQUIRED to carry — a missing or mismatched literal
        // would survive the constructor check above but break under an
        // identifier-mangling production build. Pinning it here fails loud if
        // the third argument to registerFrameworkSingleton ever drifts.
        expect(container.has("CookieManager")).toBe(true);
    });

    test("the registered token resolves to a real CookieManager instance, not merely a recorded binding", async () => {
        const container = registerWith({ maxBodySize: 16777216 });

        const manager = await container.resolve<CookieManager>(COOKIE_MANAGER_TOKEN);

        expect(manager).toBeInstanceOf(CookieManager);
    });
});

describe("HttpFrameworkModule.register() — secure: \"auto\" resolves against app.environment at the module seam", () => {
    test("with app.environment = 'production', the registered manager applies Secure by default — observed by flushing a plain cookie that never calls .secure()", async () => {
        const container = registerWith({ maxBodySize: 16777216 }, { environment: "production" });
        const manager = await container.resolve<CookieManager>(COOKIE_MANAGER_TOKEN);

        // A plain cookie writes its value verbatim (no crypto) and sets no
        // `secure` attribute, so the only thing that can put `Secure` on the
        // header is the policy default the module resolved from the environment.
        const setCookie = await flushOneCookie(manager, Cookie.create("token", "v").plain());

        // Pin the production-derived default specifically: `Secure` present,
        // not just "a header was emitted".
        expect(setCookie).toContain("Secure");
    });

    test("with NO app config (app.environment defaults to 'development'), the registered manager does NOT apply Secure by default", async () => {
        // No `app` namespace at all — the module reads
        // config("app.environment", "development"), so the default branch is
        // what resolves `secure: "auto"` to false. This is the seam that would
        // silently ship Secure-less cookies in prod (or, inverted, break local
        // HTTP) if the auto resolution regressed.
        const container = registerWith({ maxBodySize: 16777216 });
        const manager = await container.resolve<CookieManager>(COOKIE_MANAGER_TOKEN);

        const setCookie = await flushOneCookie(manager, Cookie.create("token", "v").plain());

        expect(setCookie).not.toContain("Secure");
    });
});

describe("HttpFrameworkModule.register() — per-cookie .secure(false) wins over the env-derived policy default", () => {
    test("under a production policy default, a cookie that explicitly opts out with .secure(false) is still written without Secure", async () => {
        const container = registerWith({ maxBodySize: 16777216 }, { environment: "production" });
        const manager = await container.resolve<CookieManager>(COOKIE_MANAGER_TOKEN);

        // Production resolves the policy default to Secure=true (proven by the
        // suite above). The per-cookie `.secure(false)` must override it — this
        // is what proves attribute resolution prefers the explicit per-cookie
        // value over the policy default rather than OR-ing them.
        const setCookie = await flushOneCookie(
            manager,
            Cookie.create("token", "v").plain().secure(false)
        );

        expect(setCookie).not.toContain("Secure");
    });
});

describe("HttpFrameworkModule.register() — the http.cookies.except list survives fromConfig", () => {
    test("an Auto cookie whose name is excepted flushes its value raw even though encrypt defaults on", async () => {
        // encrypt defaults to true, so an `Auto` cookie would normally be
        // AEAD-encrypted (and would require Lockbox setup to flush). The
        // `except` list must carry through `fromConfig` into the resolved
        // config so this name is treated as plaintext — the value reaches the
        // wire verbatim, no crypto involved. Observing the RAW value on the
        // header is what proves the name skipped encryption.
        const container = registerWith({
            maxBodySize: 16777216,
            cookies: { except: ["XSRF-TOKEN"] },
        });
        const manager = await container.resolve<CookieManager>(COOKIE_MANAGER_TOKEN);

        const rawValue = "plain-csrf-token-value";
        const setCookie = await flushOneCookie(manager, Cookie.create("XSRF-TOKEN", rawValue));

        // The exact plaintext appears in the header. If the name had NOT been
        // excepted, an Auto cookie under encrypt-on would either be ciphertext
        // (value absent) or the flush would fail reaching for an unconfigured
        // Lockbox — so finding the verbatim value pins that `except` carried
        // through fromConfig.
        expect(setCookie).toContain(`XSRF-TOKEN=${rawValue}`);
    });

    test("a non-excepted name is NOT treated as plaintext — the except list is name-scoped, not a blanket switch", async () => {
        // The except list above is real; a DIFFERENT name must remain on the
        // encrypt-by-default path. Flushing it with crypto unconfigured throws
        // (the encrypted branch reaches for Lockbox), which is the path-unique
        // signal that this name was NOT in the plaintext set — contrasting the
        // sibling case and pinning that `except` is per-name, not all-or-nothing.
        const container = registerWith({
            maxBodySize: 16777216,
            cookies: { except: ["XSRF-TOKEN"] },
        });
        const manager = await container.resolve<CookieManager>(COOKIE_MANAGER_TOKEN);

        const context = testContext(new Request("http://localhost/"));
        context.response.cookie(Cookie.create("session", "secret"));

        // An encrypt-by-default Auto cookie cannot be flushed without a Lockbox,
        // so the flush rejects when it reaches for the encryption module — and
        // the rejection must come from THAT path, not some unrelated failure.
        // Asserting on the Lockbox message pins the encrypted branch: a bare
        // "it threw" could pass for the wrong reason, whereas only the
        // crypto-unavailable path names Lockbox / EncryptionManager.
        await expect(manager.flush(context)).rejects.toThrow(/Lockbox|EncryptionManager/);
    });
});
