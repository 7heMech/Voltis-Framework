// The session: values a request stores for the requests that follow, read and written with the
// typed keys a module declares.

// Declaring a module's session values.
export { SessionSchema } from "@voltis/modules/Session/SessionSchema";
export type { SessionKey } from "@voltis/modules/Session/SessionKey";
export type { FormerSessionKey } from "@voltis/modules/Session/FormerSessionKey";
export type { SessionValue } from "@voltis/modules/Session/Types/SessionValue";

// A request's own session, as a type: application code is handed one, and never builds one.
export type { RequestSession } from "@voltis/modules/Session/RequestSession";

// The session store outside a request, injectable anywhere.
export { SessionManager } from "@voltis/modules/Session/SessionManager";
export type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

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
export { SessionSchemaError } from "@voltis/modules/Session/Errors/SessionSchemaError";
export { SessionTableMismatchError } from "@voltis/modules/Session/Errors/SessionTableMismatchError";
export { SessionTableMissingError } from "@voltis/modules/Session/Errors/SessionTableMissingError";
export { SessionValueError } from "@voltis/modules/Session/Errors/SessionValueError";
