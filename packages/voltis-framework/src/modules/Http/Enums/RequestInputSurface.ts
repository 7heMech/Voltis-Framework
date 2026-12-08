/**
 * The part of a request that a parsed view of its input was built from:
 * the body, or the query string. Carried by the 400s that refuse input
 * after it parsed, so a handler or a log entry can tell the two apart.
 */
export const RequestInputSurface = {
    Body:  "body",
    Query: "query",
} as const;

export type RequestInputSurface = typeof RequestInputSurface[keyof typeof RequestInputSurface];
