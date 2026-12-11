import type { Context } from "#voltis/modules/Http/Context";
import { HttpMethod, isHttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import type { HttpRequest } from "#voltis/modules/Http/HttpRequest";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { Router } from "#voltis/modules/Http/Routing/Router";
import type {
    PreflightRouteResolveResult,
    RouteResolveResult,
} from "#voltis/modules/Http/Routing/Router";
import type { CorsConfig, NormalisedCorsConfig } from "#voltis/modules/Http/Cors/Types/CorsConfig";
import { RouteCorsMode } from "#voltis/modules/Http/Cors/Enums/RouteCorsMode";
import type { RouteCorsDefinition } from "#voltis/modules/Http/Cors/Types/RouteCors";
import { CorsConfigurationNormaliser } from "#voltis/modules/Http/Cors/CorsConfigurationNormaliser";

type ParsedRequestOrigin = {
    hasOriginHeader: boolean;
    isValidOrigin: boolean;
    value: string | null;
};

type ParsedRequestedHeaders = {
    originalValues: readonly string[];
    normalisedValues: readonly string[];
};

type ParsedPreflightMethod =
    | { status: "valid"; method: HttpMethod }
    | { status: "invalid" };

type PreflightRouteResolution =
    | { status: "not-attempted" }
    | PreflightRouteResolveResult;

type CorsRequestState = {
    isCorsRequest: boolean;
    isPreflightRequest: boolean;
    requestOrigin: ParsedRequestOrigin;
    preflightRequestedMethod: ParsedPreflightMethod;
    preflightRequestedHeaders: ParsedRequestedHeaders;
    preflightRouteResolution: PreflightRouteResolution;
    effectiveConfiguration: NormalisedCorsConfig | null;
};

const corsRequestStateKey = "__voltis_cors_request_state__";
const corsPreflightDeniedMessage = "CORS preflight request denied.";

export class CorsRequestProcessor
{
    private readonly corsConfigurationNormaliser: CorsConfigurationNormaliser;
    private globalConfiguration: NormalisedCorsConfig | null;

    public constructor()
    {
        this.corsConfigurationNormaliser = new CorsConfigurationNormaliser();
        this.globalConfiguration = null;
    }

    /**
     * The single definition of the CORS preflight shape: an OPTIONS request
     * carrying both an `Origin` and an `Access-Control-Request-Method`
     * header. The check is presence-only — origin validity and method
     * parsing happen later, inside preflight handling.
     *
     * Owned here because the processor is what answers preflights. The
     * HttpKernel consumes the same predicate to exclude preflight-shaped
     * requests from the automatic OPTIONS courtesy, so the two layers can
     * never drift apart. Static so the kernel can consult it on headless
     * kernels, where no processor instance is wired.
     */
    public static isPreflightShaped(request: HttpRequest): boolean
    {
        return request.isOptions()
            && request.header("Origin") !== null
            && request.header("Access-Control-Request-Method") !== null;
    }

    public configureGlobalPolicy(corsConfig: CorsConfig): void
    {
        this.globalConfiguration = this.corsConfigurationNormaliser.normalise(corsConfig);
    }

    public prepareRequestState(
        context: Context,
        router: Router,
        routeResolveResult: RouteResolveResult
    ): void
    {
        const parsedRequestOrigin = this.parseRequestOrigin(context.request.header("Origin"));
        const accessControlRequestMethod = context.request.header("Access-Control-Request-Method");
        const isCorsRequest = parsedRequestOrigin.hasOriginHeader;
        const isPreflightRequest = CorsRequestProcessor.isPreflightShaped(context.request);

        let preflightRequestedMethod: ParsedPreflightMethod = { status: "invalid" };
        let preflightRouteResolution: PreflightRouteResolution = { status: "not-attempted" };
        let effectiveRouteCorsDefinition: RouteCorsDefinition | null = routeResolveResult.status === "matched"
            ? routeResolveResult.handle.definition.metadata.cors
            : null;

        if (isPreflightRequest)
        {
            const announcedMethod = accessControlRequestMethod!.trim().toUpperCase();

            if (isHttpMethod(announcedMethod))
            {
                // The request a preflight announces goes to this same URL,
                // so it is handled as the method a form's override in the
                // query string names, when overrides are on. The preflight
                // is judged as that method, as the request itself will be:
                // against the route it will run and the methods allowed.
                const requestedMethod = context.request.methodIfSentAs(announcedMethod);

                preflightRequestedMethod = { status: "valid", method: requestedMethod };
                preflightRouteResolution = router.resolvePreflightRoute(context, requestedMethod);
                effectiveRouteCorsDefinition = preflightRouteResolution.status === "matched"
                    ? preflightRouteResolution.handle.definition.metadata.cors
                    : null;
            }
        }

        const corsRequestState: CorsRequestState = {
            isCorsRequest: isCorsRequest,
            isPreflightRequest: isPreflightRequest,
            requestOrigin: parsedRequestOrigin,
            preflightRequestedMethod: preflightRequestedMethod,
            preflightRequestedHeaders: this.parseRequestedHeaders(
                context.request.header("Access-Control-Request-Headers")
            ),
            preflightRouteResolution: preflightRouteResolution,
            effectiveConfiguration: this.resolveEffectiveConfiguration(effectiveRouteCorsDefinition),
        };

        context.set(corsRequestStateKey, corsRequestState);
    }

    public async handle(context: Context, next: () => Promise<HttpResponse>): Promise<HttpResponse>
    {
        const corsRequestState = this.readRequestState(context);

        // If CORS state was not prepared, behave as a transparent pass-through middleware.
        if (corsRequestState === null)
        {
            return await next();
        }

        // Preflight requests are short-circuited and should not continue into deeper middleware.
        if (corsRequestState.isPreflightRequest)
        {
            this.respondToPreflightRequest(context, corsRequestState);
            return context.response;
        }

        // Non-preflight requests continue normally, then receive CORS response headers on unwind.
        const downstreamResponse = await next();
        this.applySimpleResponseHeaders(context, corsRequestState);
        return downstreamResponse;
    }

    public reapplyCorsHeadersAfterError(context: Context): void
    {
        const corsRequestState = this.readRequestState(context);

        if (corsRequestState === null || corsRequestState.isPreflightRequest)
        {
            return;
        }

        this.applySimpleResponseHeaders(context, corsRequestState);
    }

    private respondToPreflightRequest(context: Context, corsRequestState: CorsRequestState): void
    {
        if (!corsRequestState.requestOrigin.isValidOrigin || corsRequestState.requestOrigin.value === null)
        {
            this.setPreflightDeniedResponse(context, corsRequestState);
            return;
        }

        if (corsRequestState.preflightRequestedMethod.status === "invalid")
        {
            this.setPreflightDeniedResponse(context, corsRequestState);
            return;
        }

        if (corsRequestState.preflightRouteResolution.status === "not-attempted")
        {
            this.setPreflightDeniedResponse(context, corsRequestState);
            return;
        }

        if (corsRequestState.preflightRouteResolution.status !== "matched")
        {
            this.applyPreflightRouteResolveResult(
                context,
                corsRequestState,
                corsRequestState.preflightRouteResolution
            );
            return;
        }

        const matchedPreflightRoute = corsRequestState.preflightRouteResolution;
        const effectiveConfiguration = corsRequestState.effectiveConfiguration;

        if (effectiveConfiguration === null)
        {
            this.setPreflightDeniedResponse(context, corsRequestState);
            return;
        }

        const allowedOrigin = this.resolveAllowedOrigin(
            effectiveConfiguration,
            corsRequestState.requestOrigin.value
        );

        if (allowedOrigin === null)
        {
            this.setPreflightDeniedResponse(context, corsRequestState);
            return;
        }

        if (!this.isMethodAllowedByConfiguration(
            effectiveConfiguration,
            corsRequestState.preflightRequestedMethod.method
        ))
        {
            this.setPreflightDeniedResponse(context, corsRequestState);
            return;
        }

        if (!this.areRequestedHeadersAllowed(
            effectiveConfiguration,
            corsRequestState.preflightRequestedHeaders.normalisedValues
        ))
        {
            this.setPreflightDeniedResponse(context, corsRequestState);
            return;
        }

        const allowMethodsHeaderValue = this.resolveAllowMethodsHeaderValue(
            effectiveConfiguration,
            matchedPreflightRoute.allowHeader
        );

        if (allowMethodsHeaderValue === null)
        {
            this.setPreflightDeniedResponse(context, corsRequestState);
            return;
        }

        const allowHeadersHeaderValue = this.resolveAllowHeadersHeaderValue(
            effectiveConfiguration,
            corsRequestState.preflightRequestedHeaders
        );

        context.response.empty(HttpStatus.NO_CONTENT);
        context.response.setHeader("Access-Control-Allow-Origin", allowedOrigin);
        context.response.setHeader("Access-Control-Allow-Methods", allowMethodsHeaderValue);

        if (allowHeadersHeaderValue !== null)
        {
            context.response.setHeader("Access-Control-Allow-Headers", allowHeadersHeaderValue);
        }

        if (effectiveConfiguration.credentials)
        {
            context.response.setHeader("Access-Control-Allow-Credentials", "true");
        }

        if (effectiveConfiguration.maxAge !== null)
        {
            context.response.setHeader("Access-Control-Max-Age", `${effectiveConfiguration.maxAge}`);
        }

        this.appendPreflightVaryHeaders(context.response, corsRequestState);
    }

    private applySimpleResponseHeaders(context: Context, corsRequestState: CorsRequestState): void
    {
        if (!corsRequestState.isCorsRequest)
        {
            return;
        }

        if (!corsRequestState.requestOrigin.isValidOrigin || corsRequestState.requestOrigin.value === null)
        {
            return;
        }

        if (corsRequestState.effectiveConfiguration === null)
        {
            return;
        }

        // The method the request was handled as, not the one that was
        // sent: the allowed methods say which routes another origin may
        // use, and a form's `POST` handled as a `DELETE` ran a `DELETE`
        // route.
        if (!this.isMethodAllowedByConfiguration(
            corsRequestState.effectiveConfiguration,
            context.request.method
        ))
        {
            return;
        }

        const allowedOrigin = this.resolveAllowedOrigin(
            corsRequestState.effectiveConfiguration,
            corsRequestState.requestOrigin.value
        );

        if (allowedOrigin === null)
        {
            return;
        }

        context.response.setHeader("Access-Control-Allow-Origin", allowedOrigin);

        if (corsRequestState.effectiveConfiguration.credentials)
        {
            context.response.setHeader("Access-Control-Allow-Credentials", "true");
        }

        if (corsRequestState.effectiveConfiguration.exposedHeaders.serialisedValue !== null)
        {
            context.response.setHeader(
                "Access-Control-Expose-Headers",
                corsRequestState.effectiveConfiguration.exposedHeaders.serialisedValue
            );
        }

        if (allowedOrigin !== "*")
        {
            context.response.vary("Origin");
        }
    }

    private applyPreflightRouteResolveResult(
        context: Context,
        corsRequestState: CorsRequestState,
        preflightRouteResolveResult: PreflightRouteResolveResult
    ): void
    {
        this.appendPreflightVaryHeaders(context.response, corsRequestState);

        if (preflightRouteResolveResult.status === "redirect")
        {
            context.response.redirect(
                preflightRouteResolveResult.location,
                preflightRouteResolveResult.statusCode
            );
            return;
        }

        if (preflightRouteResolveResult.status === "not-found")
        {
            context.response.text("Not Found", HttpStatus.NOT_FOUND);
            return;
        }

        // At this point, the path resolved but the requested preflight method is not allowed for it.
        context.response
            .setHeader("Allow", preflightRouteResolveResult.allowHeader)
            .text("Method Not Allowed", HttpStatus.METHOD_NOT_ALLOWED);
    }

    private setPreflightDeniedResponse(context: Context, corsRequestState: CorsRequestState): void
    {
        this.appendPreflightVaryHeaders(context.response, corsRequestState);
        context.response.text(corsPreflightDeniedMessage, HttpStatus.FORBIDDEN);
    }

    private resolveEffectiveConfiguration(routeCorsDefinition: RouteCorsDefinition | null): NormalisedCorsConfig | null
    {
        if (routeCorsDefinition === null || routeCorsDefinition.mode === RouteCorsMode.INHERIT)
        {
            return this.globalConfiguration;
        }

        if (routeCorsDefinition.mode === RouteCorsMode.DISABLED)
        {
            return null;
        }

        return routeCorsDefinition.config;
    }

    private resolveAllowedOrigin(
        effectiveConfiguration: NormalisedCorsConfig,
        requestOrigin: string
    ): string | null
    {
        if (effectiveConfiguration.origins.mode === "wildcard")
        {
            return "*";
        }

        // Returning null here means the request origin is not in the configured allow-list.
        return effectiveConfiguration.origins.values.has(requestOrigin)
            ? requestOrigin
            : null;
    }

    private isMethodAllowedByConfiguration(
        effectiveConfiguration: NormalisedCorsConfig,
        requestMethod: HttpMethod
    ): boolean
    {
        if (effectiveConfiguration.methods.mode === "wildcard")
        {
            return true;
        }

        if (effectiveConfiguration.methods.values.has(requestMethod))
        {
            return true;
        }

        // If request is HEAD, allow it when GET is allowed
        return requestMethod === HttpMethod.HEAD
            && effectiveConfiguration.methods.values.has(HttpMethod.GET);
    }

    private areRequestedHeadersAllowed(
        effectiveConfiguration: NormalisedCorsConfig,
        requestedHeaderNames: readonly string[]
    ): boolean
    {
        if (effectiveConfiguration.headers.mode === "wildcard")
        {
            return true;
        }

        return requestedHeaderNames.every((requestedHeaderName) => {
            return effectiveConfiguration.headers.values.has(requestedHeaderName);
        });
    }

    private resolveAllowMethodsHeaderValue(
        effectiveConfiguration: NormalisedCorsConfig,
        routeAllowHeader: string
    ): string | null
    {
        const allowedMethods = this.parseAllowHeader(routeAllowHeader).filter((allowedMethod) => {
            return this.isMethodAllowedByConfiguration(effectiveConfiguration, allowedMethod);
        });

        // If true, it means there are no allowed methods in the route and CORS policy.
        if (allowedMethods.length === 0)
        {
            // Returning null means there is no method overlap between the route and CORS policy.
            return null;
        }

        return allowedMethods.join(", ");
    }

    private resolveAllowHeadersHeaderValue(
        effectiveConfiguration: NormalisedCorsConfig,
        requestedHeaders: ParsedRequestedHeaders
    ): string | null
    {
        if (effectiveConfiguration.headers.mode === "wildcard")
        {
            // Returning null means the preflight did not request any headers, so we omit Allow-Headers.
            return requestedHeaders.originalValues.length === 0
                ? null
                : requestedHeaders.originalValues.join(", ");
        }

        return effectiveConfiguration.headers.serialisedValue;
    }

    private appendPreflightVaryHeaders(
        response: HttpResponse,
        corsRequestState: CorsRequestState
    ): void
    {
        const varyHeaders = [
            "Origin",
            "Access-Control-Request-Method",
        ];

        if (corsRequestState.preflightRequestedHeaders.originalValues.length > 0)
        {
            varyHeaders.push("Access-Control-Request-Headers");
        }

        response.vary(...varyHeaders);
    }

    private parseAllowHeader(allowHeader: string): HttpMethod[]
    {
        return allowHeader.split(",").map((method) => {
            return method.trim().toUpperCase();
        }).filter((method): method is HttpMethod => {
            return isHttpMethod(method);
        });
    }

    private parseRequestOrigin(originHeaderValue: string | null): ParsedRequestOrigin
    {
        if (originHeaderValue === null)
        {
            return {
                hasOriginHeader: false,
                isValidOrigin: false,
                value: null,
            };
        }

        const trimmedOriginValue = originHeaderValue.trim();

        if (trimmedOriginValue.length === 0)
        {
            return {
                hasOriginHeader: true,
                isValidOrigin: false,
                value: null,
            };
        }

        if (trimmedOriginValue === "null")
        {
            return {
                hasOriginHeader: true,
                isValidOrigin: true,
                value: trimmedOriginValue,
            };
        }

        try
        {
            const parsedOrigin = new URL(trimmedOriginValue);

            return {
                hasOriginHeader: true,
                isValidOrigin: parsedOrigin.origin !== "null",
                value: parsedOrigin.origin === "null"
                    ? null
                    : parsedOrigin.origin,
            };
        }
        catch
        {
            return {
                hasOriginHeader: true,
                isValidOrigin: false,
                value: null,
            };
        }
    }

    private parseRequestedHeaders(requestedHeadersHeaderValue: string | null): ParsedRequestedHeaders
    {
        if (requestedHeadersHeaderValue === null)
        {
            return {
                originalValues: [],
                normalisedValues: [],
            };
        }

        const originalValues: string[] = [];
        const normalisedValues: string[] = [];
        const seenHeaderNames = new Set<string>();

        for (const requestedHeaderName of requestedHeadersHeaderValue.split(","))
        {
            const trimmedHeaderName = requestedHeaderName.trim();

            if (trimmedHeaderName.length === 0)
            {
                continue;
            }

            const lowerCaseHeaderName = trimmedHeaderName.toLowerCase();

            if (seenHeaderNames.has(lowerCaseHeaderName))
            {
                continue;
            }

            seenHeaderNames.add(lowerCaseHeaderName);
            originalValues.push(trimmedHeaderName);
            normalisedValues.push(lowerCaseHeaderName);
        }

        return {
            originalValues: originalValues,
            normalisedValues: normalisedValues,
        };
    }

    private readRequestState(context: Context): CorsRequestState | null
    {
        return context.get<CorsRequestState>(corsRequestStateKey) ?? null;
    }
}
