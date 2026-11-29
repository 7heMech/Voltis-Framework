import {
    isHttpMethod,
    type HttpMethod,
} from "@voltis/modules/Http/Enums/HttpMethod";
import { CsrfRequestNames } from "@voltis/modules/Http/Csrf/CsrfRequestNames";
import type {
    CorsAllowedHeaders,
    CorsAllowedMethods,
    CorsAllowedOrigins,
    CorsConfig,
    NormalisedCorsConfig,
} from "@voltis/modules/Http/Cors/Types/CorsConfig";

/*
 * Validates HTTP header token names used in CORS config.
 * Examples:
 * - valid: "Content-Type", "X-Trace-Id", "Authorization"
 * - invalid: "X Test" (space), "X/Test" (slash), "" (empty)
 */
const headerNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export class CorsConfigurationNormaliser
{
    public normalise(corsConfig: CorsConfig): NormalisedCorsConfig
    {
        const normalisedOrigins = this.normaliseOrigins(corsConfig.origins);
        const normalisedMethods = this.normaliseMethods(corsConfig.methods ?? "*");
        const normalisedHeaders = this.normaliseHeaders(corsConfig.headers ?? "*");
        const normalisedExposedHeaders = this.normaliseExposedHeaders(corsConfig.exposedHeaders ?? []);
        const credentials = corsConfig.credentials ?? false;
        const maxAge = this.normaliseMaxAge(corsConfig.maxAge);

        if (credentials && normalisedOrigins.mode === "wildcard")
        {
            throw new Error("CORS cannot enable credentials while allowing all origins with '*'.");
        }

        // Every opaque origin sends `Origin: null`: a sandboxed iframe, a
        // data: URL, a local file. Allowing it with credentials would let
        // any such page read responses sent with the visitor's cookies.
        if (credentials && normalisedOrigins.values.has("null"))
        {
            throw new Error(
                "CORS cannot enable credentials while allowing the 'null' origin, which every sandboxed iframe, "
                + "data: URL and local file sends, so any such page could read responses sent with the visitor's cookies."
            );
        }

        return Object.freeze({
            origins: normalisedOrigins,
            methods: normalisedMethods,
            headers: normalisedHeaders,
            exposedHeaders: normalisedExposedHeaders,
            credentials: credentials,
            maxAge: maxAge,
        });
    }

    private normaliseOrigins(origins: CorsAllowedOrigins): NormalisedCorsConfig["origins"]
    {
        if (origins === "*")
        {
            return Object.freeze({
                mode: "wildcard",
                values: new Set<string>(),
            });
        }

        if (origins.length === 0)
        {
            throw new Error("CORS origins must contain at least one origin or use '*'.");
        }

        const normalisedOrigins = new Set<string>();

        for (const origin of origins)
        {
            const trimmedOrigin = origin.trim();

            if (trimmedOrigin.length === 0)
            {
                throw new Error("CORS origins cannot contain empty origin values.");
            }

            if (trimmedOrigin === "*")
            {
                throw new Error("CORS wildcard origins must use '*' directly, not inside an origins array.");
            }

            normalisedOrigins.add(this.normaliseOriginValue(trimmedOrigin));
        }

        return Object.freeze({
            mode: "list",
            values: normalisedOrigins,
        });
    }

    private normaliseMethods(methods: CorsAllowedMethods): NormalisedCorsConfig["methods"]
    {
        if (methods === "*")
        {
            return Object.freeze({
                mode: "wildcard",
                values: new Set<HttpMethod>(),
                orderedValues: [],
                serialisedValue: null,
            });
        }

        if (methods.length === 0)
        {
            throw new Error("CORS methods must contain at least one method or use '*'.");
        }

        const normalisedMethods = new Set<HttpMethod>();
        const orderedMethods: HttpMethod[] = [];

        for (const method of methods)
        {
            if (!isHttpMethod(method))
            {
                throw new Error(`Unsupported CORS method: ${method}`);
            }

            if (normalisedMethods.has(method))
            {
                continue;
            }

            normalisedMethods.add(method);
            orderedMethods.push(method);
        }

        return Object.freeze({
            mode: "list",
            values: normalisedMethods,
            orderedValues: orderedMethods,
            serialisedValue: orderedMethods.join(", "),
        });
    }

    private normaliseHeaders(headers: CorsAllowedHeaders): NormalisedCorsConfig["headers"]
    {
        if (headers === "*")
        {
            return Object.freeze({
                mode: "wildcard",
                values: new Set<string>(),
                originalValues: [],
                serialisedValue: null,
            });
        }

        if (headers.length === 0)
        {
            throw new Error("CORS headers must contain at least one header or use '*'.");
        }

        const normalisedHeaders = new Set<string>();
        const originalValues: string[] = [];

        for (const headerName of headers)
        {
            const trimmedHeaderName = headerName.trim();

            if (trimmedHeaderName.length === 0)
            {
                throw new Error("CORS headers cannot contain empty header values.");
            }

            if (!headerNamePattern.test(trimmedHeaderName))
            {
                throw new Error(`Invalid CORS header name: ${trimmedHeaderName}`);
            }

            const lowerCaseHeaderName = trimmedHeaderName.toLowerCase();

            if (normalisedHeaders.has(lowerCaseHeaderName))
            {
                continue;
            }

            normalisedHeaders.add(lowerCaseHeaderName);
            originalValues.push(trimmedHeaderName);
        }

        return Object.freeze({
            mode: "list",
            values: normalisedHeaders,
            originalValues: originalValues,
            serialisedValue: originalValues.join(", "),
        });
    }

    private normaliseExposedHeaders(exposedHeaders: readonly string[]): NormalisedCorsConfig["exposedHeaders"]
    {
        const normalisedHeaderNames = new Set<string>();
        const originalValues: string[] = [];

        for (const exposedHeaderName of exposedHeaders)
        {
            const trimmedHeaderName = exposedHeaderName.trim();

            if (trimmedHeaderName.length === 0)
            {
                throw new Error("CORS exposed headers cannot contain empty header values.");
            }

            if (!headerNamePattern.test(trimmedHeaderName))
            {
                throw new Error(`Invalid CORS exposed header name: ${trimmedHeaderName}`);
            }

            const lowerCaseHeaderName = trimmedHeaderName.toLowerCase();

            // A response carries the session's CSRF token in this header
            // for the application's own pages. Exposing it would let a
            // script on an allowed origin read the token of a visitor whose
            // request it sent with their cookie.
            if (lowerCaseHeaderName === CsrfRequestNames.HEADER_NAME.toLowerCase())
            {
                throw new Error(
                    `CORS exposed headers cannot contain '${CsrfRequestNames.HEADER_NAME}': it carries the session's CSRF token, `
                    + "which a page of another origin must never be able to read."
                );
            }

            if (normalisedHeaderNames.has(lowerCaseHeaderName))
            {
                continue;
            }

            normalisedHeaderNames.add(lowerCaseHeaderName);
            originalValues.push(trimmedHeaderName);
        }

        return Object.freeze({
            values: originalValues,
            serialisedValue: originalValues.length === 0
                ? null
                : originalValues.join(", "),
        });
    }

    private normaliseMaxAge(maxAge: number | undefined): number | null
    {
        if (maxAge === undefined)
        {
            return null;
        }

        if (!Number.isInteger(maxAge) || maxAge < 0)
        {
            throw new Error("CORS maxAge must be a non-negative integer.");
        }

        return maxAge;
    }

    private normaliseOriginValue(origin: string): string
    {
        if (origin === "null")
        {
            return origin;
        }

        let parsedOrigin: URL;

        try
        {
            parsedOrigin = new URL(origin);
        }
        catch
        {
            throw new Error(`Invalid CORS origin: ${origin}`);
        }

        if (parsedOrigin.origin === "null")
        {
            throw new Error(`Invalid CORS origin: ${origin}`);
        }

        if (parsedOrigin.pathname !== "/" || parsedOrigin.search !== "" || parsedOrigin.hash !== "")
        {
            throw new Error(
                `CORS origins must be origin-only values without paths, queries, or fragments: ${origin}`
            );
        }

        return parsedOrigin.origin;
    }
}
