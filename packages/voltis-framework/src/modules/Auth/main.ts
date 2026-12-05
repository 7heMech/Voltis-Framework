// The user store: the facade, its helper twin and the injectable manager
export { Auth } from "@voltis/modules/Auth/Auth";
export { auth } from "@voltis/modules/Auth/Helpers/auth";
export { AuthManager } from "@voltis/modules/Auth/AuthManager";

// Passwords: the reset link, the first-password link, and setting and checking a password
export { Passwords } from "@voltis/modules/Auth/Passwords";
export { passwords } from "@voltis/modules/Auth/Helpers/passwords";
export { PasswordManager } from "@voltis/modules/Auth/PasswordManager";

// Email verification: the code a signed-in user types in
export { EmailVerification } from "@voltis/modules/Auth/EmailVerification";
export { emailVerification } from "@voltis/modules/Auth/Helpers/emailVerification";
export { EmailVerifier } from "@voltis/modules/Auth/EmailVerifier";

// Magic sign-in links
export { MagicLinks } from "@voltis/modules/Auth/MagicLinks";
export { magicLinks } from "@voltis/modules/Auth/Helpers/magicLinks";
export { MagicLinkManager } from "@voltis/modules/Auth/MagicLinkManager";

// The bases an app's own auth mail classes extend
export { PasswordResetMail } from "@voltis/modules/Auth/Mail/PasswordResetMail";
export { FirstPasswordMail } from "@voltis/modules/Auth/Mail/FirstPasswordMail";
export { EmailVerificationMail } from "@voltis/modules/Auth/Mail/EmailVerificationMail";
export { MagicLinkMail } from "@voltis/modules/Auth/Mail/MagicLinkMail";
export { EmailChangeCodeMail } from "@voltis/modules/Auth/Mail/EmailChangeCodeMail";
export { EmailChangeNoticeMail } from "@voltis/modules/Auth/Mail/EmailChangeNoticeMail";

// The users table: the framework's columns, spread into the app's own table
export { userColumns } from "@voltis/modules/Auth/Schema/Helpers/userColumns";

// Middleware
export { LoadAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/LoadAuthenticatedUserMiddleware";
export { RequireAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/RequireAuthenticatedUserMiddleware";
export { RequireGuestMiddleware } from "@voltis/modules/Auth/Middleware/RequireGuestMiddleware";
export { RequireVerifiedEmailMiddleware } from "@voltis/modules/Auth/Middleware/RequireVerifiedEmailMiddleware";
export { RefuseWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/RefuseWhileImpersonatingMiddleware";
export { AllowWritesWhileImpersonatingMiddleware } from "@voltis/modules/Auth/Middleware/AllowWritesWhileImpersonatingMiddleware";

// Events — framework events an app listens to
export { UserCreatedEvent } from "@voltis/modules/Auth/Events/UserCreatedEvent";
export { UserDeletedEvent } from "@voltis/modules/Auth/Events/UserDeletedEvent";
export { UserSignedInEvent } from "@voltis/modules/Auth/Events/UserSignedInEvent";
export { UserSignedOutEvent } from "@voltis/modules/Auth/Events/UserSignedOutEvent";
export { SignInFailedEvent } from "@voltis/modules/Auth/Events/SignInFailedEvent";
export { PasswordResetRequestedEvent } from "@voltis/modules/Auth/Events/PasswordResetRequestedEvent";
export { PasswordChangedEvent } from "@voltis/modules/Auth/Events/PasswordChangedEvent";
export { EmailVerifiedEvent } from "@voltis/modules/Auth/Events/EmailVerifiedEvent";
export { EmailChangeRequestedEvent } from "@voltis/modules/Auth/Events/EmailChangeRequestedEvent";
export { EmailChangedEvent } from "@voltis/modules/Auth/Events/EmailChangedEvent";
export { ImpersonationStartedEvent } from "@voltis/modules/Auth/Events/ImpersonationStartedEvent";
export { ImpersonationEndedEvent } from "@voltis/modules/Auth/Events/ImpersonationEndedEvent";

// Value sets the calls answer with, and the events and errors carry
export { SignInMethod } from "@voltis/modules/Auth/Enums/SignInMethod";
export { SignOutReason } from "@voltis/modules/Auth/Enums/SignOutReason";
export { SignInFailureReason } from "@voltis/modules/Auth/Enums/SignInFailureReason";
export { PasswordChangeReason } from "@voltis/modules/Auth/Enums/PasswordChangeReason";
export { VerificationSendOutcome } from "@voltis/modules/Auth/Enums/VerificationSendOutcome";
export { VerificationCodeState } from "@voltis/modules/Auth/Enums/VerificationCodeState";
export { FirstPasswordLinkOutcome } from "@voltis/modules/Auth/Enums/FirstPasswordLinkOutcome";
export { EmailChangeRequestOutcome } from "@voltis/modules/Auth/Enums/EmailChangeRequestOutcome";
export { EmailChangeResendOutcome } from "@voltis/modules/Auth/Enums/EmailChangeResendOutcome";
export { PendingEmailChangeCodeState } from "@voltis/modules/Auth/Enums/PendingEmailChangeCodeState";
export { EmailChangeReason } from "@voltis/modules/Auth/Enums/EmailChangeReason";
export { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
export { AuthInstallationGap } from "@voltis/modules/Auth/Enums/AuthInstallationGap";
export { AuthTransactionRefusal } from "@voltis/modules/Auth/Enums/AuthTransactionRefusal";
export { ImpersonationEndReason } from "@voltis/modules/Auth/Enums/ImpersonationEndReason";
export { ImpersonationRefusal } from "@voltis/modules/Auth/Enums/ImpersonationRefusal";

// Exceptions — what a visitor did, answered by the HTTP layer
export { InvalidCredentialsException } from "@voltis/modules/Auth/Exceptions/InvalidCredentialsException";
export { EmailTakenException } from "@voltis/modules/Auth/Exceptions/EmailTakenException";
export { EmailUnchangedException } from "@voltis/modules/Auth/Exceptions/EmailUnchangedException";
export { AlreadyAuthenticatedException } from "@voltis/modules/Auth/Exceptions/AlreadyAuthenticatedException";
export { EmailUnverifiedException } from "@voltis/modules/Auth/Exceptions/EmailUnverifiedException";
export { IncorrectPasswordException } from "@voltis/modules/Auth/Exceptions/IncorrectPasswordException";
export { InvalidResetLinkException } from "@voltis/modules/Auth/Exceptions/InvalidResetLinkException";
export { InvalidMagicLinkException } from "@voltis/modules/Auth/Exceptions/InvalidMagicLinkException";
export { InvalidVerificationCodeException } from "@voltis/modules/Auth/Exceptions/InvalidVerificationCodeException";
export { ImpersonationRefusedException } from "@voltis/modules/Auth/Exceptions/ImpersonationRefusedException";
export { ImpersonationReadOnlyException } from "@voltis/modules/Auth/Exceptions/ImpersonationReadOnlyException";
export { ImpersonationEndedException } from "@voltis/modules/Auth/Exceptions/ImpersonationEndedException";
export { ImpersonationActiveException } from "@voltis/modules/Auth/Exceptions/ImpersonationActiveException";

// Errors — how the app is set up, or how a call was made
export { AuthError } from "@voltis/modules/Auth/Errors/AuthError";
export { AuthConfigMissingError } from "@voltis/modules/Auth/Errors/AuthConfigMissingError";
export { AuthConfigInvalidError } from "@voltis/modules/Auth/Errors/AuthConfigInvalidError";
export { AuthNotConfiguredError } from "@voltis/modules/Auth/Errors/AuthNotConfiguredError";
export { AuthFrameworkModuleMissingError } from "@voltis/modules/Auth/Errors/AuthFrameworkModuleMissingError";
export { AuthAlreadyConfiguredError } from "@voltis/modules/Auth/Errors/AuthAlreadyConfiguredError";
export { AuthConfiguredTooLateError } from "@voltis/modules/Auth/Errors/AuthConfiguredTooLateError";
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
export { AuthMailNotConfiguredError } from "@voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
export { AuthMailClassError } from "@voltis/modules/Auth/Errors/AuthMailClassError";
export { AuthMailRequestError } from "@voltis/modules/Auth/Errors/AuthMailRequestError";
export { AuthMailNotSentError } from "@voltis/modules/Auth/Errors/AuthMailNotSentError";
export { UnusablePasswordError } from "@voltis/modules/Auth/Errors/UnusablePasswordError";
export { UnusableEmailAddressError } from "@voltis/modules/Auth/Errors/UnusableEmailAddressError";
export { InvalidAuthOptionError } from "@voltis/modules/Auth/Errors/InvalidAuthOptionError";
export { ImpersonationRuleMissingError } from "@voltis/modules/Auth/Errors/ImpersonationRuleMissingError";
export { NotImpersonatingError } from "@voltis/modules/Auth/Errors/NotImpersonatingError";

// Types
export type { RequestAuth } from "@voltis/modules/Auth/RequestAuth";
export type { AuthTypes } from "@voltis/modules/Auth/Types/AuthTypes";
export type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
export type { AuthUserId } from "@voltis/modules/Auth/Types/AuthUserId";
export type { NewUser } from "@voltis/modules/Auth/Types/NewUser";
export type { AuthDeclaration } from "@voltis/modules/Auth/Types/AuthDeclaration";
export type { AuthMailClasses } from "@voltis/modules/Auth/Types/AuthMailClasses";
export type { AuthInstallationStatus } from "@voltis/modules/Auth/Types/AuthInstallationStatus";
export type { AuthInstallationGapReport } from "@voltis/modules/Auth/Types/AuthInstallationGapReport";
export type { CreateUserOptions } from "@voltis/modules/Auth/Types/CreateUserOptions";
export type { DeleteUserOptions } from "@voltis/modules/Auth/Types/DeleteUserOptions";
export type { ResetPasswordInput } from "@voltis/modules/Auth/Types/ResetPasswordInput";
export type { SetPasswordOptions } from "@voltis/modules/Auth/Types/SetPasswordOptions";
export type { ChangePasswordInput } from "@voltis/modules/Auth/Types/ChangePasswordInput";
export type { VerificationSendReport } from "@voltis/modules/Auth/Types/VerificationSendReport";
export type { VerificationCodeStatus } from "@voltis/modules/Auth/Types/VerificationCodeStatus";
export type { FirstPasswordLinkReport } from "@voltis/modules/Auth/Types/FirstPasswordLinkReport";
export type { ChangePasswordOptions } from "@voltis/modules/Auth/Types/ChangePasswordOptions";
export type { RequestEmailChangeInput } from "@voltis/modules/Auth/Types/RequestEmailChangeInput";
export type { ConfirmEmailChangeOptions } from "@voltis/modules/Auth/Types/ConfirmEmailChangeOptions";
export type { ChangeEmailOptions } from "@voltis/modules/Auth/Types/ChangeEmailOptions";
export type { EmailChangeRequestReport } from "@voltis/modules/Auth/Types/EmailChangeRequestReport";
export type { EmailChangeResendReport } from "@voltis/modules/Auth/Types/EmailChangeResendReport";
export type { PendingEmailChange } from "@voltis/modules/Auth/Types/PendingEmailChange";
export type { ImpersonateOptions } from "@voltis/modules/Auth/Types/ImpersonateOptions";
export type { ImpersonationRule } from "@voltis/modules/Auth/Types/ImpersonationRule";
export type { PasswordResetMailProps } from "@voltis/modules/Auth/Types/PasswordResetMailProps";
export type { FirstPasswordMailProps } from "@voltis/modules/Auth/Types/FirstPasswordMailProps";
export type { EmailVerificationMailProps } from "@voltis/modules/Auth/Types/EmailVerificationMailProps";
export type { MagicLinkMailProps } from "@voltis/modules/Auth/Types/MagicLinkMailProps";
export type { EmailChangeCodeMailProps } from "@voltis/modules/Auth/Types/EmailChangeCodeMailProps";
export type { EmailChangeNoticeMailProps } from "@voltis/modules/Auth/Types/EmailChangeNoticeMailProps";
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
    AuthEmailChangeConfig,
    AuthMagicLinksConfig,
    AuthImpersonationConfig,
    AuthMailConfig,
    AuthStreamsConfig,
    AuthPruneConfig,
} from "@voltis/modules/Auth/Config/AuthConfig";
