// The session: values a request stores for the requests that follow, read and written with the
// typed keys a module declares.

// Declaring a module's session values.
export { SessionSchema } from "@voltis/modules/Session/SessionSchema";
export type { SessionKey } from "@voltis/modules/Session/SessionKey";
export type { FormerSessionKey } from "@voltis/modules/Session/FormerSessionKey";
export type { SessionValue } from "@voltis/modules/Session/Types/SessionValue";

// A request's own session, as a type: application code is handed one, by
// `context.session`, and never builds one.
export type { RequestSession } from "@voltis/modules/Session/RequestSession";

// Gives a route, or a group of routes, a session.
export { SessionMiddleware } from "@voltis/modules/Session/Middleware/SessionMiddleware";

// Makes the requests of one session take turns on a route.
export { SessionLockMiddleware } from "@voltis/modules/Session/Middleware/SessionLockMiddleware";

// Refuses a request that would change something unless one of the
// application's own pages sent it with the session's CSRF token.
export { VerifyCsrfTokenMiddleware } from "@voltis/modules/Session/Middleware/VerifyCsrfTokenMiddleware";

// The events the session dispatches: framework events, which application
// code listens to in a module's events() hook and never dispatches.
export { SessionStartedEvent } from "@voltis/modules/Session/Events/SessionStartedEvent";
export { SessionRegeneratedEvent } from "@voltis/modules/Session/Events/SessionRegeneratedEvent";
export { SessionInvalidatedEvent } from "@voltis/modules/Session/Events/SessionInvalidatedEvent";
export { SessionUserAttachedEvent } from "@voltis/modules/Session/Events/SessionUserAttachedEvent";
export { SessionUserDetachedEvent } from "@voltis/modules/Session/Events/SessionUserDetachedEvent";
export { SessionsRevokedEvent } from "@voltis/modules/Session/Events/SessionsRevokedEvent";
export type { SessionRevocationScope } from "@voltis/modules/Session/Types/SessionRevocationScope";

// What a session's user agent says about its device.
export { SessionDeviceType } from "@voltis/modules/Session/Enums/SessionDeviceType";
export type { SessionDevice } from "@voltis/modules/Session/Types/SessionDevice";

// The session store outside a request, injectable anywhere.
export { SessionManager } from "@voltis/modules/Session/SessionManager";
export type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";
export type { SessionSummary } from "@voltis/modules/Session/Types/SessionSummary";
export type { SessionRevocation } from "@voltis/modules/Session/Types/SessionRevocation";

// The shape of `config/session.ts`.
export type {
    SessionConfigShape,
    SessionCookieConfig,
    SessionLockConfig,
} from "@voltis/modules/Session/Config/SessionConfig";

// Errors.
export { SessionError } from "@voltis/modules/Session/Errors/SessionError";
export { SessionClosedError } from "@voltis/modules/Session/Errors/SessionClosedError";
export { SessionConfigInvalidError } from "@voltis/modules/Session/Errors/SessionConfigInvalidError";
export { SessionConfigMissingError } from "@voltis/modules/Session/Errors/SessionConfigMissingError";
export { SessionInTransactionError } from "@voltis/modules/Session/Errors/SessionInTransactionError";
export { SessionNotStartedError } from "@voltis/modules/Session/Errors/SessionNotStartedError";
export { SessionReservedKeyError } from "@voltis/modules/Session/Errors/SessionReservedKeyError";
export { SessionSchemaError } from "@voltis/modules/Session/Errors/SessionSchemaError";
export { SessionUserIdError } from "@voltis/modules/Session/Errors/SessionUserIdError";
export { SessionUserNotAttachedError } from "@voltis/modules/Session/Errors/SessionUserNotAttachedError";
export { SessionTableMismatchError } from "@voltis/modules/Session/Errors/SessionTableMismatchError";
export { SessionTableMissingError } from "@voltis/modules/Session/Errors/SessionTableMissingError";
export { SessionValueError } from "@voltis/modules/Session/Errors/SessionValueError";
