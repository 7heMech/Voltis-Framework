export const HttpMethod = {
    GET: "GET",
    POST: "POST",
    PUT: "PUT",
    PATCH: "PATCH",
    DELETE: "DELETE",
    HEAD: "HEAD",
    OPTIONS: "OPTIONS",
    TRACE: "TRACE",
    CONNECT: "CONNECT",
} as const;

export type HttpMethod = typeof HttpMethod[keyof typeof HttpMethod];

const supportedHttpMethods = new Set<string>(Object.values(HttpMethod));
export function isHttpMethod(value: string): value is HttpMethod
{
    return supportedHttpMethods.has(value);
}

