/**
 * Canonical media-type identifiers used across the HTTP module for content
 * negotiation, response Content-Types, and route `produces` declarations.
 *
 * Values are **bare** media types with no `charset` parameter — charset is a
 * response-encoding concern appended only when a body is written
 * (`HttpResponse` composes `MediaType.Json + "; charset=utf-8"`). Negotiation
 * and matching must never see a charset, so it is deliberately absent here.
 *
 * Follows the same const-object + derived-union shape as `HttpMethod` and
 * `HttpStatus` so userland can pass a reference (`request.accepts(MediaType.Json)`)
 * rather than a stringly-typed literal — refactor-safe and discoverable. The
 * negotiation methods still accept any `string`, since arbitrary registered
 * media types are valid; `MediaType` is a convenience, not a constraint.
 */
export const MediaType = {
    Json: "application/json",
    Html: "text/html",
    Text: "text/plain",
    Xml: "application/xml",
    XmlText: "text/xml",
    Form: "application/x-www-form-urlencoded",
    Multipart: "multipart/form-data",
    OctetStream: "application/octet-stream",
    EventStream: "text/event-stream",
    Any: "*/*",
} as const;

export type MediaType = typeof MediaType[keyof typeof MediaType];
