import { config } from "@voltis/modules/Config/Helpers/config";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { FactoryResolutionContext } from "@voltis/modules/Container/Types/ServiceFactory";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { RouteUrlMaterialiser } from "@voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { UrlSigner } from "@voltis/modules/Http/Url/UrlSigner";
import { ValidateSignatureMiddleware } from "@voltis/modules/Http/Middleware/ValidateSignatureMiddleware";
import { EncryptionManager } from "@voltis/modules/Encryption/EncryptionManager";
import type { HttpConfigShape } from "@voltis/modules/Http/Config/HttpConfig";
import { HttpConfigMissingError } from "@voltis/modules/Http/Config/HttpConfigMissingError";
import { InvalidBodySizeLimitError } from "@voltis/modules/Http/Config/InvalidBodySizeLimitError";
import { ByteSize } from "@voltis/modules/Utilities/ByteSize";
import { ForwardedHeaderResolver } from "@voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { TrustedProxyConfiguration } from "@voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { FrameworkModule } from "@voltis/modules/System/FrameworkModule";

/**
 * Wires the HTTP module's trusted-proxy resolution into the framework.
 *
 *   - `register()`  requires `config/http.ts` to be present (fail-loud,
 *                   the Hashing posture — `config/http.ts` is a required
 *                   config file; trusted-proxy support is opt-in by
 *                   VALUE, not by file presence) and validates the
 *                   required `maxBodySize` value (a positive integer
 *                   byte count, enforced as the request-body cap).
 *                   Builds the immutable
 *                   {@link TrustedProxyConfiguration} and the
 *                   {@link ForwardedHeaderResolver}, and registers the
 *                   resolver on the container under `'ForwardedHeaderResolver'`.
 *
 *                   The resolver is consumed on the per-request hot path
 *                   by `HttpServer` (which resolves it from the container
 *                   and threads it into each request) — there is no
 *                   global accessor. The container registration also
 *                   makes it injectable for userland trust checks via its
 *                   `isTrustedProxy(ip)` convenience.
 *
 *   - `boot()`      emits a warning when trust-all (`trustedProxies: '*'`)
 *                   is active, since it is only safe behind a
 *                   network-isolated load balancer.
 *
 * This module depends on no other framework module, so its position in
 * `FrameworkModules.ts` is incidental, not load-bearing. Every framework
 * `register()` runs before any `boot()`, and the global `log()` accessor is
 * configured during `Application`'s logger bootstrapping (before any
 * framework module runs), so `boot()` can emit the trust-all warning from
 * anywhere in the array.
 */
export class HttpFrameworkModule extends FrameworkModule
{
    private configuration: TrustedProxyConfiguration | null = null;

    public override register(container: ServiceContainer): void
    {
        if (config.has("http") === false)
        {
            throw new HttpConfigMissingError();
        }

        const httpConfig = config.getOrFail<HttpConfigShape>("http");

        // `maxBodySize` is the one required VALUE in `config/http.ts`
        // (the trusted-proxy keys are opt-in by value). It is forwarded
        // to `Bun.serve`'s `maxRequestBodySize` transport ceiling and
        // enforced per-request by the kernel, so an absent or malformed
        // value must fail the boot here rather than silently leave the
        // server on Bun's permissive default.
        if (ByteSize.isPositiveByteCount(httpConfig.maxBodySize) === false)
        {
            throw new InvalidBodySizeLimitError(
                "The 'http.maxBodySize' config value",
                httpConfig.maxBodySize
            );
        }

        // `fromConfig` parses every `trustedProxies` entry into an
        // IpRange and throws InvalidCidrRangeError on a malformed one, so
        // a typo'd proxy fails the boot here rather than silently
        // downgrading the app to "trust nobody".
        this.configuration = TrustedProxyConfiguration.fromConfig(httpConfig);

        const resolver = new ForwardedHeaderResolver(this.configuration);

        // Already-built instance + explicit `typeName` for minification
        // safety; the container uses ForwardedHeaderResolver only as a
        // lookup token and never calls `new` on it. Mirrors the cast
        // Hashing/Validation use for their pre-built singletons.
        container.registerFrameworkSingleton(
            ForwardedHeaderResolver as unknown as ServiceConstructor<ForwardedHeaderResolver>,
            resolver,
            "ForwardedHeaderResolver"
        );

        // Build the cookie manager from the (optional) `http.cookies` block and
        // register it as a framework singleton. The server threads it into
        // request construction (inbound decrypt / verify) and the kernel
        // (outbound flush), mirroring the proxy resolver above — no global
        // accessor. `secure: "auto"` is resolved against the app environment
        // here, at register time, where it is already known.
        const isProduction = config<string>("app.environment", "development") === "production";
        const cookieManager = CookieManager.fromConfig(httpConfig.cookies, isProduction);

        container.registerFrameworkSingleton(
            CookieManager as unknown as ServiceConstructor<CookieManager>,
            cookieManager,
            "CookieManager"
        );

        // URL generation is request-independent — its base is the configured
        // `app.url`. This is registered as a LAZY factory deliberately: the
        // generator needs the COMPILED Router (the named-route index only exists
        // after `Router.compile()`, which runs in `SystemKernel.boot` AFTER every
        // framework `register()`), so eager construction here is impossible. A
        // lazy singleton factory resolves on first use (post-boot), the correct
        // exception to the usual eager-construction preference. The container's
        // StructuralGraphValidator treats framework factories as opaque leaves,
        // so resolving Router inside the body does not affect boot validation.
        container.registerFrameworkSingletonFactory(
            UrlGenerator,
            async (context: FactoryResolutionContext) => {

                const router = await context.resolve(Router);
                const encryptionManager = await context.resolve(EncryptionManager);

                return new UrlGenerator(
                    router.namedRouteRegistry(),
                    router.controllerActionRouteIndex(),
                    new RouteUrlMaterialiser(),
                    new UrlSigner(encryptionManager),
                    // `app.url` read lazily on first absolute URL — fail-loud on
                    // use, never at boot, so an app that builds no absolute URLs
                    // (or a minimal fixture) boots without requiring it.
                    () => config.getOrFail<string>("app.url")
                );
            },
            "UrlGenerator"
        );

        // The `signed` route guard. Registered as a framework service so the
        // container threads the UrlGenerator into it when a route references the
        // class — framework middleware are not AST-scanned, so without this the
        // container could not satisfy its dependency.
        container.registerFrameworkSingletonFactory(
            ValidateSignatureMiddleware,
            async (context: FactoryResolutionContext) =>
                new ValidateSignatureMiddleware(await context.resolve(UrlGenerator)),
            "ValidateSignatureMiddleware"
        );
    }

    public override boot(_container: ServiceContainer): void
    {
        if (this.configuration === null)
        {
            return;
        }

        if (this.configuration.trustsAllProxies)
        {
            log().channel("Server").warn(
                "Trusted proxies is set to '*' — every direct peer is trusted to set X-Forwarded-* headers. " +
                "This is only safe when the app is network-isolated so that nothing but your load balancer can " +
                "open a socket to it (e.g. a private subnet + security group in front of an AWS ALB). If the app " +
                "port is reachable directly, any client can spoof their IP, scheme, and host."
            );
        }

        if (this.configuration.hostAllowlistHasBareWildcard)
        {
            log().channel("Server").warn(
                "Trusted hosts contains a bare '*' — unlike trusted proxies, '*' is NOT allow-all here. It is " +
                "treated as the literal host '*', which matches no real Host header, so the host firewall rejects " +
                "EVERY request with 400 untrusted_host. Use '*.example.com' to allow subdomains, or list your exact " +
                "public hosts (e.g. 'shop.example.com')."
            );
        }
    }
}
