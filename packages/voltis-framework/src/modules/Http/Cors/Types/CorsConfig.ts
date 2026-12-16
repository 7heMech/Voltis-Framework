import type { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";

export type CorsAllowedOrigins = "*" | readonly string[];
export type CorsAllowedMethods = "*" | readonly HttpMethod[];
export type CorsAllowedHeaders = "*" | readonly string[];

export type CorsConfig = {
    origins: CorsAllowedOrigins;
    methods?: CorsAllowedMethods;
    headers?: CorsAllowedHeaders;
    exposedHeaders?: readonly string[];
    credentials?: boolean;
    maxAge?: number;
};

export type NormalisedCorsConfig = Readonly<{
    origins: Readonly<{
        mode: "wildcard" | "list";
        values: ReadonlySet<string>;
    }>;
    methods: Readonly<{
        mode: "wildcard" | "list";
        values: ReadonlySet<HttpMethod>;
        orderedValues: readonly HttpMethod[];
        serialisedValue: string | null;
    }>;
    headers: Readonly<{
        mode: "wildcard" | "list";
        values: ReadonlySet<string>;
        originalValues: readonly string[];
        serialisedValue: string | null;
    }>;
    exposedHeaders: Readonly<{
        values: readonly string[];
        serialisedValue: string | null;
    }>;
    credentials: boolean;
    maxAge: number | null;
}>;
