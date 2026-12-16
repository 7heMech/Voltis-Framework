// Exception handling — HTTP-specific subclasses live here; the
// channel-agnostic `ExceptionHandler` base and the `ExceptionReport` value
// object live in `voltis/exceptions` and are re-exported below for
// convenience so HTTP userland never has to import from two paths.
export { ControllerExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/ControllerExceptionHandler";
export { HttpExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
export type { ExceptionHandlerMapping } from "#voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
// What an error view is given, for typing the props of a view declared as
// `errorViews` on the HTTP kernel.
export type { ErrorViewProps } from "#voltis/modules/Http/ExceptionHandling/Types/ErrorViewProps";
export { ExceptionReport } from "#voltis/modules/ExceptionHandling/ExceptionReport";

// HTTP exceptions
export { HttpException } from "#voltis/modules/Http/Exceptions/HttpException";
export { BadRequestException } from "#voltis/modules/Http/Exceptions/BadRequestException";
export { MalformedBodyException } from "#voltis/modules/Http/Exceptions/MalformedBodyException";
export { MalformedInputException } from "#voltis/modules/Http/Exceptions/MalformedInputException";
export { InputLimitExceededException } from "#voltis/modules/Http/Exceptions/InputLimitExceededException";
export { MalformedRouteParameterException } from "#voltis/modules/Http/Exceptions/MalformedRouteParameterException";
export { UnsafeRouteParameterException } from "#voltis/modules/Http/Exceptions/UnsafeRouteParameterException";
export { UnsafeInputKeyException } from "#voltis/modules/Http/Exceptions/UnsafeInputKeyException";
export { PayloadTooLargeException } from "#voltis/modules/Http/Exceptions/PayloadTooLargeException";
export { UnsupportedMediaTypeException } from "#voltis/modules/Http/Exceptions/UnsupportedMediaTypeException";
export { UnauthorisedException } from "#voltis/modules/Http/Exceptions/UnauthorisedException";
export { ForbiddenException } from "#voltis/modules/Http/Exceptions/ForbiddenException";
export { NotFoundException } from "#voltis/modules/Http/Exceptions/NotFoundException";
export { ConflictException } from "#voltis/modules/Http/Exceptions/ConflictException";
export { GoneException } from "#voltis/modules/Http/Exceptions/GoneException";
export { TooManyRequestsException } from "#voltis/modules/Http/Exceptions/TooManyRequestsException";
export { NotAcceptableException } from "#voltis/modules/Http/Exceptions/NotAcceptableException";
export { InternalServerErrorException } from "#voltis/modules/Http/Exceptions/InternalServerErrorException";
export { ServiceUnavailableException } from "#voltis/modules/Http/Exceptions/ServiceUnavailableException";
export { UntrustedHostException } from "#voltis/modules/Http/Exceptions/UntrustedHostException";
export { ConflictingForwardedHeadersException } from "#voltis/modules/Http/Exceptions/ConflictingForwardedHeadersException";

// HTTP header value-object errors — library/mechanism failures (a value could
// not be expressed in a header's grammar), not HTTP-status responses. They
// extend Error via HttpHeaderError, not HttpException.
export { HttpHeaderError } from "#voltis/modules/Http/Headers/Errors/HttpHeaderError";
export { InvalidEntityTagError } from "#voltis/modules/Http/Headers/Errors/InvalidEntityTagError";
export { InvalidCacheDirectiveError } from "#voltis/modules/Http/Headers/Errors/InvalidCacheDirectiveError";

// Core classes
export { HttpRequest } from "#voltis/modules/Http/HttpRequest";
export { RequestUrl } from "#voltis/modules/Http/RequestUrl";
export { HttpResponse } from "#voltis/modules/Http/HttpResponse";
export { Context } from "#voltis/modules/Http/Context";
export type { RespondToMap, RespondToCallback } from "#voltis/modules/Http/Context";
export type { ResponseFinalisedListener } from "#voltis/modules/Http/Types/ResponseFinalisedListener";
export type { RequestEnding } from "#voltis/modules/Http/Session/Types/RequestEnding";
export { ResponseAlreadyFinalisedError } from "#voltis/modules/Http/Errors/ResponseAlreadyFinalisedError";
export { AcceptHeader } from "#voltis/modules/Http/Headers/AcceptHeader";
export { CacheControl } from "#voltis/modules/Http/Headers/CacheControl";
export { HttpKernel } from "#voltis/modules/Http/HttpKernel";
export { HttpKernelDefinition } from "#voltis/modules/Http/HttpKernelDefinition";
export { Middleware } from "#voltis/modules/Http/Middleware/Middleware";
export { Router } from "#voltis/modules/Http/Routing/Router";
export { RouteDefinitionBuilder } from "#voltis/modules/Http/Routing/RouteDefinitionBuilder";

// API resources — the base userland resources extend to decide exactly
// what a response sends (`make()`, `collection()`, `page()`). The errors
// are programmer errors that extend Error, not HttpException:
// ResourceError is the family of a resource used in a way that cannot
// shape a response — ResourceInvocationError when a static method runs
// detached from its class, AsyncResourceOutputError when `toJson()`
// returns a promise. `response.json()` refuses a value with no JSON
// form: ResponseCycleError for one that refers back to itself, and
// EmptyJsonResponseError for undefined, a function or a symbol, which
// would send an empty body (`EmptyJsonValueKind` names which), and
// `response.xml()` refuses a key that is not a valid XML name with
// InvalidXmlNameError.
// `response.view()` throws ViewRenderingUnavailableError on a response
// built with no view renderer behind it.
export { Resource } from "#voltis/modules/Http/Resources/Resource";
export { ResourceError } from "#voltis/modules/Http/Resources/Errors/ResourceError";
export { ResourceInvocationError } from "#voltis/modules/Http/Resources/Errors/ResourceInvocationError";
export { AsyncResourceOutputError } from "#voltis/modules/Http/Resources/Errors/AsyncResourceOutputError";
export { ResponseCycleError } from "#voltis/modules/Http/Errors/ResponseCycleError";
export { EmptyJsonResponseError } from "#voltis/modules/Http/Errors/EmptyJsonResponseError";
export type { EmptyJsonValueKind } from "#voltis/modules/Http/Json/Types/EmptyJsonValueKind";
export { InvalidXmlNameError } from "#voltis/modules/Http/Errors/InvalidXmlNameError";
export { ViewRenderingUnavailableError } from "#voltis/modules/Http/View/Errors/ViewRenderingUnavailableError";

// Request input accessors — typed query / body / route-param
// coercion against the `v.*` validator vocabulary
export { QueryInputs } from "#voltis/modules/Http/Inputs/QueryInputs";
export type { QueryValue } from "#voltis/modules/Http/Inputs/QueryInputs";
export { BodyInputs } from "#voltis/modules/Http/Inputs/BodyInputs";
export type { InferAsOutput } from "#voltis/modules/Http/Inputs/InferAsOutput";

// Input transforms — declared on the HTTP kernel's `inputTransforms` field to
// normalise every request's parsed body at the parse layer. `InputTransform` is
// the contract userland implements to write its own; `InputTransformReference` is
// the type of each `inputTransforms` entry (the container-constructible class
// reference, so a transform may carry injected constructor dependencies); the two
// built-ins are listed by reference. The registry, stack builder, and resolver are
// framework internals and are deliberately NOT exported.
export type {
    InputTransform,
    InputTransformReference,
} from "#voltis/modules/Http/Inputs/Transforms/InputTransform";
export { TrimStrings } from "#voltis/modules/Http/Inputs/Transforms/TrimStrings";
export { ConvertEmptyStringsToNull } from "#voltis/modules/Http/Inputs/Transforms/ConvertEmptyStringsToNull";

// Controllers
export { Controller } from "#voltis/modules/Http/Controllers/Controller";
export {
    bindController,
    type ControllerDefinitionConstructor,
} from "#voltis/modules/Http/Controllers/ControllerBinder";

// Enums
export { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
export { HttpScheme } from "#voltis/modules/Http/Enums/HttpScheme";
export { RequestInputSurface } from "#voltis/modules/Http/Enums/RequestInputSurface";
export { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
export { MediaType } from "#voltis/modules/Http/Enums/MediaType";

// Security headers — the value sets for the `http.securityHeaders` config
// block, so userland can pass references (`XFrameOption.Deny`) instead of
// string literals. The normaliser and stamper are framework internals and
// are deliberately NOT exported; the config shape reaches userland as
// `HttpConfigShape['securityHeaders']`, and per-route opt-out is
// `.withoutSecurityHeaders()` on the route builder.
export { XFrameOption } from "#voltis/modules/Http/SecurityHeaders/Enums/XFrameOption";
export { ReferrerPolicy } from "#voltis/modules/Http/SecurityHeaders/Enums/ReferrerPolicy";

// Cookies — the immutable Cookie builder plus its attribute enums. The
// CookieManager, jar, parser, and serializer are framework internals and are
// deliberately NOT exported; userland queues cookies via `response.cookie(...)`
// and reads them via `request.cookie(...)` / `request.signedCookie(...)`.
export { Cookie } from "#voltis/modules/Http/Cookies/Cookie";
export type { CookieAttributes } from "#voltis/modules/Http/Cookies/Cookie";
export { CookieSameSite } from "#voltis/modules/Http/Cookies/Enums/CookieSameSite";
export { CookieProtection } from "#voltis/modules/Http/Cookies/Enums/CookieProtection";

// Streaming and server-sent events — `stream()` / `eventStream()` live on
// HttpResponse, `bodyStream()` on HttpRequest, and the client-disconnect
// signal on `request.signal`. The writers and the request body stream are
// framework-constructed (type export only, the Redirector discipline);
// ServerSentEvent is the constructible value object. The stream engine,
// heartbeat scheduler, and RequestAbortBroker are framework internals and
// are deliberately NOT exported.
export { ServerSentEvent } from "#voltis/modules/Http/Streaming/ServerSentEvent";
export type { ServerSentEventOptions } from "#voltis/modules/Http/Streaming/ServerSentEvent";
export type { StreamWriter } from "#voltis/modules/Http/Streaming/StreamWriter";
export type { EventStreamWriter } from "#voltis/modules/Http/Streaming/EventStreamWriter";
export type { RequestBodyStream } from "#voltis/modules/Http/Streaming/RequestBodyStream";
export type { StreamCallback, EventStreamCallback } from "#voltis/modules/Http/Streaming/StreamedResponseBody";
export type { StreamOptions, EventStreamOptions } from "#voltis/modules/Http/HttpResponse";

// Streaming errors — mechanism failures (writing after close, an invalid
// event field, a malformed heartbeat interval, crossing the one-shot
// body-consumption modes), extending Error via HttpStreamingError, not
// HttpException. Catch the whole family with
// `{ exceptions: [HttpStreamingError], handler }`.
export { HttpStreamingError } from "#voltis/modules/Http/Streaming/Errors/HttpStreamingError";
export { StreamClosedError } from "#voltis/modules/Http/Streaming/Errors/StreamClosedError";
export { EventStreamClosedError } from "#voltis/modules/Http/Streaming/Errors/EventStreamClosedError";
export { InvalidServerSentEventError } from "#voltis/modules/Http/Streaming/Errors/InvalidServerSentEventError";
export { InvalidHeartbeatIntervalError } from "#voltis/modules/Http/Streaming/Errors/InvalidHeartbeatIntervalError";
export { RequestBodyAlreadyBufferedError } from "#voltis/modules/Http/Streaming/Errors/RequestBodyAlreadyBufferedError";
export { RequestBodyAlreadyStreamedError } from "#voltis/modules/Http/Streaming/Errors/RequestBodyAlreadyStreamedError";

// Trusted proxy / X-Forwarded-* support. ForwardedHeaderResolver is the
// injectable trust-check service (its `isTrustedProxy(ip)` convenience is
// the userland-facing entry point); HttpConfigShape lets userland type
// `config/http.ts`, mirroring `CorsConfig`.
export { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
export { TrustedHostNotConfiguredError } from "#voltis/modules/Http/TrustedProxy/Errors/TrustedHostNotConfiguredError";
export type { HttpConfigShape } from "#voltis/modules/Http/Config/HttpConfig";

// Middleware
export type { MiddlewareContract } from "#voltis/modules/Http/Middleware/Contracts/MiddlewareContract";
export type { MiddlewareNext } from "#voltis/modules/Http/Middleware/Types/MiddlewareNext";
export type { CorsConfig } from "#voltis/modules/Http/Cors/Types/CorsConfig";
export type {
    MiddlewareClass,
    MiddlewareReference,
    BoundMiddlewareReference,
} from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";

// Middleware groups and aliases
export {
    defineMiddlewareGroups,
    HttpGroup,
} from "#voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
export type { MiddlewareGroupKey } from "#voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
export { defineMiddlewareAliases } from "#voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
export type { MiddlewareAliasKey } from "#voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
export type { MiddlewareRouteReference } from "#voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";
export type { MiddlewareRegistrationContext } from "#voltis/modules/Http/Middleware/Types/MiddlewareRegistrationContext";

// Routing
export type { RouteHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
export type { RouteContext } from "#voltis/modules/Http/Routing/Types/RouteHandler";
export type { RouteGroupOptions } from "#voltis/modules/Http/Routing/Types/RouteGroupOptions";

// URL generation — inject UrlGenerator anywhere a URL is needed (controllers,
// jobs, commands, mailers). Uri is the fluent URI value object; Redirector is
// reached via `context.redirect` (type export only — instances come from there).
export { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
export { Uri } from "#voltis/modules/Http/Url/Uri";
export type { UrlGenerationOptions } from "#voltis/modules/Http/Url/Types/UrlGenerationOptions";
export type {
    RouteParameterMap,
    RouteParameterValue,
} from "#voltis/modules/Http/Routing/Types/RouteParameterMap";
export type { Redirector } from "#voltis/modules/Http/Redirector";

// Thrown when app.url is missing or unusable at boot, and by a link helper
// asked for a full URL while app.url is empty
export { InvalidApplicationUrlError } from "#voltis/modules/Http/Url/InvalidApplicationUrlError";

// Reverse-routing errors — thrown by UrlGenerator's route() / action() (and at
// boot for duplicate / invalid route names). Catch the whole family with one
// handler via `{ exceptions: [RouteUrlGenerationError], handler }` (prototype-
// chain dispatch matches every subclass), or map a specific subclass for a
// tailored response.
export { RouteUrlGenerationError } from "#voltis/modules/Http/Routing/Errors/RouteUrlGenerationError";
export { UnknownRouteNameError } from "#voltis/modules/Http/Routing/Errors/UnknownRouteNameError";
export { MissingRouteParameterError } from "#voltis/modules/Http/Routing/Errors/MissingRouteParameterError";
export { InvalidRouteParameterError } from "#voltis/modules/Http/Routing/Errors/InvalidRouteParameterError";
export { UnknownRouteActionError } from "#voltis/modules/Http/Routing/Errors/UnknownRouteActionError";
export { AmbiguousRouteActionError } from "#voltis/modules/Http/Routing/Errors/AmbiguousRouteActionError";
export { DuplicateRouteNameError } from "#voltis/modules/Http/Routing/Errors/DuplicateRouteNameError";
export { InvalidRouteNameError } from "#voltis/modules/Http/Routing/Errors/InvalidRouteNameError";

// Fallback-route errors: thrown as routes are registered, for a second
// fallback() and for one registered in a group with a prefix, a domain
// or a subdomain.
export { DuplicateFallbackRouteError } from "#voltis/modules/Http/Routing/Errors/DuplicateFallbackRouteError";
export { ScopedFallbackRouteError } from "#voltis/modules/Http/Routing/Errors/ScopedFallbackRouteError";
export { FallbackRouteScope } from "#voltis/modules/Http/Routing/Enums/FallbackRouteScope";

// Signed URLs — the `signed` route guard and the 403 it raises (render a custom
// "link expired" page by registering a handler for InvalidSignatureException).
export { ValidateSignatureMiddleware } from "#voltis/modules/Http/Middleware/ValidateSignatureMiddleware";
export { InvalidSignatureException } from "#voltis/modules/Http/Exceptions/InvalidSignatureException";

// What the CSRF middleware (`VerifyCsrfTokenMiddleware`, from voltis/session)
// refuses a request with: one another site sent, and one whose token is
// missing or no longer the session's. Both are answered with a 403 by
// default; register a handler for either to answer it another way.
export { CsrfOriginException } from "#voltis/modules/Http/Exceptions/CsrfOriginException";
export { CsrfTokenMismatchException } from "#voltis/modules/Http/Exceptions/CsrfTokenMismatchException";
export type { CsrfComparedOrigins } from "#voltis/modules/Http/Types/CsrfComparedOrigins";
export type { CsrfTokenRefusalDetails } from "#voltis/modules/Http/Types/CsrfTokenRefusalDetails";
