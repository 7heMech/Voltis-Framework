// The user store: the facade, its helper twin and the injectable manager
export { Auth } from "@voltis/modules/Auth/Auth";
export { auth } from "@voltis/modules/Auth/Helpers/auth";
export { AuthManager } from "@voltis/modules/Auth/AuthManager";

// The users table: the framework's columns, spread into the app's own table
export { userColumns } from "@voltis/modules/Auth/Schema/Helpers/userColumns";

// Middleware
export { LoadAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/LoadAuthenticatedUserMiddleware";
export { RequireAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/RequireAuthenticatedUserMiddleware";
export { RequireGuestMiddleware } from "@voltis/modules/Auth/Middleware/RequireGuestMiddleware";
export { RequireVerifiedEmailMiddleware } from "@voltis/modules/Auth/Middleware/RequireVerifiedEmailMiddleware";

// Events — framework events an app listens to
export { UserCreatedEvent } from "@voltis/modules/Auth/Events/UserCreatedEvent";
export { UserDeletedEvent } from "@voltis/modules/Auth/Events/UserDeletedEvent";
export { UserSignedInEvent } from "@voltis/modules/Auth/Events/UserSignedInEvent";
export { UserSignedOutEvent } from "@voltis/modules/Auth/Events/UserSignedOutEvent";
export { SignInFailedEvent } from "@voltis/modules/Auth/Events/SignInFailedEvent";

// Value sets the events and errors carry
export { SignInMethod } from "@voltis/modules/Auth/Enums/SignInMethod";
export { SignInFailureReason } from "@voltis/modules/Auth/Enums/SignInFailureReason";
export { AuthTransactionRefusal } from "@voltis/modules/Auth/Enums/AuthTransactionRefusal";

// Exceptions — what a visitor did, answered by the HTTP layer
export { InvalidCredentialsException } from "@voltis/modules/Auth/Exceptions/InvalidCredentialsException";
export { EmailTakenException } from "@voltis/modules/Auth/Exceptions/EmailTakenException";
export { AlreadyAuthenticatedException } from "@voltis/modules/Auth/Exceptions/AlreadyAuthenticatedException";
export { EmailUnverifiedException } from "@voltis/modules/Auth/Exceptions/EmailUnverifiedException";

// Errors — how the app is set up, or how a call was made
export { AuthError } from "@voltis/modules/Auth/Errors/AuthError";
export { AuthConfigMissingError } from "@voltis/modules/Auth/Errors/AuthConfigMissingError";
export { AuthConfigInvalidError } from "@voltis/modules/Auth/Errors/AuthConfigInvalidError";
export { AuthNotConfiguredError } from "@voltis/modules/Auth/Errors/AuthNotConfiguredError";
export { AuthAlreadyConfiguredError } from "@voltis/modules/Auth/Errors/AuthAlreadyConfiguredError";
export { AuthUsersTableError } from "@voltis/modules/Auth/Errors/AuthUsersTableError";
export { AuthNotStartedError } from "@voltis/modules/Auth/Errors/AuthNotStartedError";
export { AuthInTransactionError } from "@voltis/modules/Auth/Errors/AuthInTransactionError";
export { AuthTableMissingError } from "@voltis/modules/Auth/Errors/AuthTableMissingError";
export { AuthTableMismatchError } from "@voltis/modules/Auth/Errors/AuthTableMismatchError";
export { ReservedUserColumnError } from "@voltis/modules/Auth/Errors/ReservedUserColumnError";
export { UnknownUserColumnError } from "@voltis/modules/Auth/Errors/UnknownUserColumnError";
export { InvalidNewUserError } from "@voltis/modules/Auth/Errors/InvalidNewUserError";
export { UserNotFoundError } from "@voltis/modules/Auth/Errors/UserNotFoundError";
export { UserInsertSkippedError } from "@voltis/modules/Auth/Errors/UserInsertSkippedError";

// Types
export type { RequestAuth } from "@voltis/modules/Auth/RequestAuth";
export type { AuthTypes } from "@voltis/modules/Auth/Types/AuthTypes";
export type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
export type { AuthUserId } from "@voltis/modules/Auth/Types/AuthUserId";
export type { NewUser } from "@voltis/modules/Auth/Types/NewUser";
export type { AuthDeclaration } from "@voltis/modules/Auth/Types/AuthDeclaration";
export type { CreateUserOptions } from "@voltis/modules/Auth/Types/CreateUserOptions";
export type { SignInCredentials } from "@voltis/modules/Auth/Types/SignInCredentials";
export type { UserColumns } from "@voltis/modules/Auth/Types/UserColumns";
export type { UserColumnsOptions } from "@voltis/modules/Auth/Types/UserColumnsOptions";
export type { ReservedUserColumn } from "@voltis/modules/Auth/Types/ReservedUserColumn";

// Config shape — used for type annotations in `config/auth.ts`
export type {
    AuthConfigShape,
    AuthPagesConfig,
    AuthPasswordsConfig,
    AuthVerificationConfig,
    AuthMagicLinksConfig,
    AuthImpersonationConfig,
    AuthMailConfig,
    AuthStreamsConfig,
    AuthPruneConfig,
} from "@voltis/modules/Auth/Config/AuthConfig";
