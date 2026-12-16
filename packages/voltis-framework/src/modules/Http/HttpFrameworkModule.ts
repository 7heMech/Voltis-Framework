import { config } from "#voltis/modules/Config/Helpers/config";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { FactoryResolutionContext } from "#voltis/modules/Container/Types/ServiceFactory";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { RouteUrlMaterialiser } from "#voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
import { UrlSigner } from "#voltis/modules/Http/Url/UrlSigner";
import { InvalidApplicationUrlError } from "#voltis/modules/Http/Url/InvalidApplicationUrlError";
import { ValidateSignatureMiddleware } from "#voltis/modules/Http/Middleware/ValidateSignatureMiddleware";
import { TrimStrings } from "#voltis/modules/Http/Inputs/Transforms/TrimStrings";
import { ConvertEmptyStringsToNull } from "#voltis/modules/Http/Inputs/Transforms/ConvertEmptyStringsToNull";
import { EncryptionManager } from "#voltis/modules/Encryption/EncryptionManager";
import type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";
import { HttpConfigMissingError } from "#voltis/modules/Http/Config/HttpConfigMissingError";
import { InvalidBodySizeLimitError } from "#voltis/modules/Http/Config/InvalidBodySizeLimitError";
import { InvalidMethodSpoofingSettingError } from "#voltis/modules/Http/Config/InvalidMethodSpoofingSettingError";
import { RequestIdPolicy } from "#voltis/modules/Http/RequestId/RequestIdPolicy";
import { ByteSize } from "#voltis/modules/Utilities/ByteSize/ByteSize";
import { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { InvalidExpansionLimitError } from "#voltis/modules/Http/Config/InvalidExpansionLimitError";
import { InvalidJsonBodyLimitError } from "#voltis/modules/Http/Config/InvalidJsonBodyLimitError";
import { JsonBodyShapeGuard } from "#voltis/modules/Http/Inputs/JsonBodyShapeGuard";
import type { JsonBodyLimits } from "#voltis/modules/Http/Inputs/Types/JsonBodyLimits";
import { InvalidHeartbeatIntervalError } from "#voltis/modules/Http/Streaming/Errors/InvalidHeartbeatIntervalError";
import { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { TrustedProxyConfiguration } from "#voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import { CookieManager } from "#voltis/modules/Http/Cookies/CookieManager";
import { SecurityHeadersConfigurationNormaliser } from "#voltis/modules/Http/SecurityHeaders/SecurityHeadersConfigurationNormaliser";
import { SecurityHeaderStamper } from "#voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import type { NormalisedSecurityHeadersPolicy } from "#voltis/modules/Http/SecurityHeaders/Config/SecurityHeadersConfig";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { FrameworkModule } from "#voltis/modules/System/FrameworkModule";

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
 *                   Also collapses the optional `http.securityHeaders`
 *                   block into a frozen policy (fail-loud on malformed
 *                   values) and registers the {@link SecurityHeaderStamper}
 *                   the server threads into the kernel, and fails the
 *                   boot on an `http.allowMethodSpoofing` value that is
 *                   not a boolean. It reads the optional `http.requestId`
 *                   block into the {@link RequestIdPolicy} the server
 *                   threads into each request and the kernel (fail-loud
 *                   on a malformed block).
 *
 *   - `boot()`      emits a warning when trust-all (`trustedProxies: '*'`)
 *                   is active, since it is only safe behind a
 *                   network-isolated load balancer; plus the two HSTS
 *                   diagnostics (an https app with no honoured
 *                   forwarded-proto path, and unmet preload-list
 *                   preconditions).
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
    // Names this module in shutdown diagnostics (a hung hook is reported
    // by displayName), which must survive minification.
    public static readonly displayName: string = "HttpFrameworkModule";

    private configuration: TrustedProxyConfiguration | null = null;
    private securityHeadersPolicy: NormalisedSecurityHeadersPolicy | null = null;
    private requestIdPolicy: RequestIdPolicy | null = null;

    public override register(container: ServiceContainer): void
    {
        if (config.has("http") === false)
        {
            throw new HttpConfigMissingError();
        }

        const httpConfig = config.getOrFail<HttpConfigShape>("http");

        // `maxBodySize` is the one required VALUE in `config/http.ts`
        // (the trusted-proxy keys are opt-in by value). It sets
        // `Bun.serve`'s `maxRequestBodySize` transport ceiling and is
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

        // The optional `allowMethodSpoofing` setting is read by SystemKernel
        // and threaded into every request. A value that is not a boolean
        // fails the boot here, so text such as "false" is never read as on
        // or as off.
        if (httpConfig.allowMethodSpoofing !== undefined && typeof httpConfig.allowMethodSpoofing !== "boolean")
        {
            throw new InvalidMethodSpoofingSettingError(httpConfig.allowMethodSpoofing);
        }

        // The optional `http.requestId` block becomes the request id policy:
        // whether requests are given an id, and where it is shown. A block
        // that cannot be read fails the boot here. The policy is registered
        // as a framework singleton the server threads into each request and
        // the kernel, like the cookie manager below, and kept on the module
        // for boot()'s check against the logger's own setting.
        this.requestIdPolicy = RequestIdPolicy.fromConfig(httpConfig.requestId);

        container.registerFrameworkSingleton(
            RequestIdPolicy as unknown as ServiceConstructor<RequestIdPolicy>,
            this.requestIdPolicy,
            "RequestIdPolicy"
        );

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
                    // `app.url` is validated eagerly at boot (presence + format)
                    // in boot() below; it is READ lazily here only so the
                    // generator stays constructible at boot to thread into every
                    // Context. An app that opts out (app.url = "") builds no
                    // absolute URLs — attempting one throws InvalidApplicationUrlError.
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

        // The built-in input transforms. They are framework-owned classes, so
        // they are NOT in the userland AST scan / compiled class registry — the
        // kernel's InputTransformResolver resolves every transform through the
        // container, so register them here as identity-keyed framework singletons
        // (explicit `typeName` for minification safety) or a production build
        // could not resolve them. Stateless and dependency-free, so eager
        // construction is correct. Userland-authored transforms, by contrast, ARE
        // AST-scanned and resolve via the dependency-map path with their injected
        // dependencies — no registration here required for them.
        container.registerFrameworkSingleton(TrimStrings, new TrimStrings(), "TrimStrings");
        container.registerFrameworkSingleton(
            ConvertEmptyStringsToNull,
            new ConvertEmptyStringsToNull(),
            "ConvertEmptyStringsToNull"
        );

        // The bracket-notation input expander — a configured framework singleton the kernel resolves
        // and arms onto each request, so form bodies and query strings expand `user[name]` / `tags[]`
        // into nested objects / arrays. The two limits are validated eagerly so a malformed tuning
        // value fails the boot here rather than silently weakening input parsing; an absent key falls
        // back to the engine's own secure default rather than a duplicated constant.
        const expansionConfig = httpConfig.bracketExpansion;
        const expansionOptions: { maxDepth?: number; maxFields?: number } = {};

        const maxDepth = HttpFrameworkModule.validateExpansionLimit(expansionConfig?.maxDepth, "maxDepth");
        if (maxDepth !== undefined)
        {
            expansionOptions.maxDepth = maxDepth;
        }

        const maxFields = HttpFrameworkModule.validateExpansionLimit(expansionConfig?.maxFields, "maxFields");
        if (maxFields !== undefined)
        {
            expansionOptions.maxFields = maxFields;
        }

        container.registerFrameworkSingleton(
            BracketKeyExpander,
            new BracketKeyExpander(expansionOptions),
            "BracketKeyExpander"
        );

        // The JSON body guard, which the kernel threads into each request, holds
        // a JSON body to the http.jsonBody limits as soon as it is parsed. Its
        // limits are validated here, as the expansion limits are; a key left
        // out takes the guard's own default.
        container.registerFrameworkSingleton(
            JsonBodyShapeGuard,
            new JsonBodyShapeGuard(HttpFrameworkModule.validateJsonBodyLimits(httpConfig.jsonBody)),
            "JsonBodyShapeGuard"
        );

        // The optional SSE heartbeat interval (`http.streaming.heartbeatIntervalMs`)
        // is validated eagerly like the expansion limits above — a malformed
        // tuning value fails the boot here rather than surfacing as broken
        // keep-alives on the first event stream. The validated value is read
        // from the config tree by SystemKernel and threaded into the server;
        // absence falls back to the framework default at the response layer.
        HttpFrameworkModule.validateHeartbeatInterval(httpConfig.streaming?.heartbeatIntervalMs);

        // The optional `http.securityHeaders` block collapses into a frozen
        // policy in one validate-and-normalise pass — a malformed value fails
        // the boot here rather than silently weakening every response. The
        // stamper is registered as a framework singleton the server threads
        // into the kernel (and applies to its own transport-level responses),
        // mirroring the cookie manager — no global accessor. The policy is
        // kept on the module for boot()'s HSTS diagnostics.
        this.securityHeadersPolicy = new SecurityHeadersConfigurationNormaliser()
            .normalise(httpConfig.securityHeaders);

        container.registerFrameworkSingleton(
            SecurityHeaderStamper as unknown as ServiceConstructor<SecurityHeaderStamper>,
            new SecurityHeaderStamper(this.securityHeadersPolicy),
            "SecurityHeaderStamper"
        );
    }

    public override boot(_container: ServiceContainer): void
    {
        this.validateApplicationUrl();
        this.warnWhenHstsPreloadPreconditionsUnmet();
        this.warnWhenShownRequestIdsAreNotLogged();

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

        this.warnWhenHstsCanNeverFire();
    }

    public override shutdown(_container: ServiceContainer): void
    {
        // No teardown required — the HTTP listener itself is drained and
        // stopped by the shutdown sequence before module hooks run.
    }

    // A request's id is shown to the client so that it can be quoted back
    // and looked up in the logs. With the logger's request-id processor off,
    // no log record carries the id, so an id a visitor quotes finds nothing
    // but the request log's own line. The two settings live in different
    // config files because the logger's also covers a queue job's records;
    // this is the one place that reads them together. A warning, not an
    // error: sending the id to a client that logs it itself is a real use.
    private warnWhenShownRequestIdsAreNotLogged(): void
    {
        if (this.requestIdPolicy === null)
        {
            return;
        }

        const idIsShownToClients = this.requestIdPolicy.sendsResponseHeader || this.requestIdPolicy.showsIdOnErrorResponses;

        if (idIsShownToClients === false || config<boolean>("logging.processors.requestId", true) !== false)
        {
            return;
        }

        log().channel("Server").warn(
            "Request ids are shown to clients, in the X-Request-Id response header or on error responses " +
            "('http.requestId'), but 'logging.processors.requestId' is off, so log records carry no request id. " +
            "An id a visitor reports can then be matched only to the request log's own record of the request, " +
            "and not to an exception's record or to anything else the request logged. Turn " +
            "'logging.processors.requestId' on, or turn 'http.requestId.responseHeader' and " +
            "'http.requestId.errorResponses' off."
        );
    }

    // HSTS is only emitted on responses to secure requests. Behind a
    // TLS-terminating proxy the request only counts as secure when the proxy
    // is trusted AND its forwarded proto header is honoured — otherwise the
    // header silently never fires. Warn on the configuration that makes that
    // certain: an https public URL with no honoured forwarded-proto path.
    private warnWhenHstsCanNeverFire(): void
    {
        if (this.securityHeadersPolicy === null || this.securityHeadersPolicy.hsts === null || this.configuration === null)
        {
            return;
        }

        if (config.getOrFail<string>("app.url").startsWith("https:") === false)
        {
            return;
        }

        if (this.configuration.hasTrustedProxies && this.configuration.trustsForwardedProto())
        {
            return;
        }

        log().channel("Server").warn(
            "HSTS is enabled and 'app.url' is https, but no trusted proxy can assert the request scheme — " +
            "'http.trustedProxies' is empty or 'proto' is not in 'http.trustedHeaders'. Behind a TLS-terminating " +
            "proxy (e.g. nginx) request.secure() stays false, so Strict-Transport-Security will never be emitted. " +
            "Configure 'http.trustedProxies' and have the proxy send X-Forwarded-Proto. If the app terminates TLS " +
            "itself, this warning does not apply."
        );
    }

    // The browsers' HSTS preload list requires includeSubDomains and a
    // max-age of at least one year — a `preload` token below those
    // thresholds produces a header the list will reject. A warning, not an
    // error: preload is a submission gate, not a protocol rule.
    private warnWhenHstsPreloadPreconditionsUnmet(): void
    {
        const hstsPolicy = this.securityHeadersPolicy?.hsts ?? null;

        if (hstsPolicy === null || hstsPolicy.preload === false)
        {
            return;
        }

        const meetsPreloadPreconditions = hstsPolicy.includeSubDomains
            && hstsPolicy.maxAgeSeconds >= SecurityHeadersConfigurationNormaliser.DEFAULT_HSTS_MAX_AGE_SECONDS;

        if (meetsPreloadPreconditions)
        {
            return;
        }

        log().channel("Server").warn(
            "HSTS 'preload' is enabled but the policy does not meet the preload list's requirements " +
            "(includeSubDomains plus a max-age of at least 31536000 seconds / one year), so browser preload " +
            "submission will reject it. Raise 'http.securityHeaders.hsts.maxAgeSeconds', enable " +
            "'includeSubDomains', or drop 'preload'."
        );
    }

    // Validate the optional `http.streaming.heartbeatIntervalMs` value: a present value must be a
    // whole number >= 0 (0 disables heartbeats), else the boot fails loud; an absent value is fine —
    // the response layer applies the framework default.
    private static validateHeartbeatInterval(value: number | undefined): void
    {
        if (value === undefined)
        {
            return;
        }

        if (Number.isInteger(value) === false || value < 0)
        {
            throw new InvalidHeartbeatIntervalError("The 'http.streaming.heartbeatIntervalMs' config value", value);
        }
    }

    // Validate an optional `http.bracketExpansion` limit: a present value must be a positive whole
    // number, else the boot fails loud; an absent value returns `undefined` so the expander falls
    // back to its own secure default rather than a duplicated constant here.
    private static validateExpansionLimit(value: number | undefined, key: string): number | undefined
    {
        if (value === undefined)
        {
            return undefined;
        }

        if (Number.isInteger(value) === false || value <= 0)
        {
            throw new InvalidExpansionLimitError(`The 'http.bracketExpansion.${key}' config value`, value);
        }

        return value;
    }

    /**
     * The `http.jsonBody` limits present in the config, each a positive
     * whole number no larger than the largest safe integer, or the boot
     * fails with `InvalidJsonBodyLimitError`. A key left out is left out
     * of the result, so the guard applies its own default.
     */
    private static validateJsonBodyLimits(jsonBodyConfig: HttpConfigShape["jsonBody"]): Partial<JsonBodyLimits>
    {
        const limits: { maxDepth?: number; maxValues?: number } = {};

        for (const limitName of ["maxDepth", "maxValues"] as const)
        {
            const value: unknown = jsonBodyConfig?.[limitName];

            if (value === undefined)
            {
                continue;
            }

            if (typeof value !== "number" || Number.isSafeInteger(value) === false || value <= 0)
            {
                throw new InvalidJsonBodyLimitError(`http.jsonBody.${limitName}`, value);
            }

            limits[limitName] = value;
        }

        return limits;
    }

    // `app.url` is the request-independent base every absolute URL is built
    // against. It is validated here at boot — fail-loud the moment it is missing
    // or malformed — rather than deferring a misconfiguration to the first
    // redirect / signed-URL request. The empty string is the explicit opt-out
    // for an app that builds no absolute URLs; the matching use-time guard lives
    // in UrlGenerator (an absolute build on an empty base throws).
    private validateApplicationUrl(): void
    {
        if (config.has("app.url") === false)
        {
            throw new InvalidApplicationUrlError(
                "'app.url' is not set. Add it to config/app.ts as your application's public URL " +
                "(e.g. 'https://example.com'), or set it to '' to opt out of absolute URL generation."
            );
        }

        const applicationUrl = config.getOrFail<string>("app.url");

        if (applicationUrl !== "" && this.isWellFormedApplicationUrl(applicationUrl) === false)
        {
            throw new InvalidApplicationUrlError(
                `'app.url' is set to '${applicationUrl}', which is not a valid absolute URL. ` +
                "Use a full http(s) URL such as 'https://example.com', or '' to opt out of absolute URL generation."
            );
        }
    }

    private isWellFormedApplicationUrl(value: string): boolean
    {
        try
        {
            const parsed = new URL(value);

            // A usable base must carry an http(s) scheme AND a host — `new URL`
            // accepts schemeful-but-hostless strings like 'https:' or
            // 'http://' that could never anchor an absolute link.
            return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.host !== "";
        }
        catch
        {
            return false;
        }
    }
}
