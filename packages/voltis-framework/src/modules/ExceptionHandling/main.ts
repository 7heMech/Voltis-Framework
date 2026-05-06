// Userland-facing channel-agnostic exception handling.
//
// Channel-specific subclasses (HttpExceptionHandler, future
// JobExceptionHandler, etc.) extend the generic `ExceptionHandler<Context>`
// base exported here. Userland code that builds its own channel handlers
// reaches for these primitives directly; HTTP userland code typically
// imports `HttpExceptionHandler` from `voltis/http` instead, which
// re-exports `ExceptionReport` for convenience.

export { ExceptionHandler } from "@voltis/modules/ExceptionHandling/ExceptionHandler";
export { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
export { DomainException } from "@voltis/modules/ExceptionHandling/DomainException";
export { AppException } from "@voltis/modules/ExceptionHandling/AppException";
