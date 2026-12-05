import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Auth } from "@voltis/modules/Auth/Auth";
import { AuthManager } from "@voltis/modules/Auth/AuthManager";
import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";
import { UserCreatedEvent } from "@voltis/modules/Auth/Events/UserCreatedEvent";
import { InvalidCredentialsException } from "@voltis/modules/Auth/Exceptions/InvalidCredentialsException";
import { PasswordResetMail } from "@voltis/modules/Auth/Mail/PasswordResetMail";
import { LoadAuthenticatedUserMiddleware } from "@voltis/modules/Auth/Middleware/LoadAuthenticatedUserMiddleware";
import { Passwords } from "@voltis/modules/Auth/Passwords";
import { userColumns } from "@voltis/modules/Auth/Schema/Helpers/userColumns";
import * as authBarrel from "@voltis/modules/Auth/main";
import type {
    AuthConfigShape,
    AuthDeclaration,
    AuthEmailChangeConfig,
    AuthImpersonationConfig,
    AuthInstallationGapReport,
    AuthInstallationStatus,
    AuthMagicLinksConfig,
    AuthMailClasses,
    AuthMailConfig,
    AuthPagesConfig,
    AuthPasswordsConfig,
    AuthPruneConfig,
    AuthStreamsConfig,
    AuthTypes,
    AuthUser,
    AuthUserId,
    AuthVerificationConfig,
    ChangeEmailOptions,
    ChangePasswordInput,
    ChangePasswordOptions,
    ConfirmEmailChangeOptions,
    CreateUserOptions,
    DeleteUserOptions,
    EmailChangeCodeMailProps,
    EmailChangeNoticeMailProps,
    EmailChangeRequestReport,
    EmailChangeResendReport,
    EmailVerificationMailProps,
    FirstPasswordLinkReport,
    FirstPasswordMailProps,
    ImpersonateOptions,
    ImpersonationRule,
    MagicLinkMailProps,
    NewUser,
    PasswordResetMailProps,
    PendingEmailChange,
    RequestAuth,
    RequestEmailChangeInput,
    ReservedUserColumn,
    ResetPasswordInput,
    SetPasswordOptions,
    SignInCredentials,
    UserColumns,
    UserColumnsOptions,
    VerificationCodeStatus,
    VerificationSendReport,
} from "@voltis/modules/Auth/main";
import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";

/**
 * `voltis/auth`, the Auth module's public surface: the four facades with
 * their helpers and the managers behind them, the six bases an app's
 * auth mail classes extend, `userColumns()`, the middleware, the events,
 * the value sets, the exceptions, the errors and the types application
 * code is written against. What finds, stores, sends, queues and prunes
 * stays off it: a store, the sender or the outbox on the barrel would let
 * an app make a link or a code by hand, outside the rules that keep each
 * one single-use and bound to its user.
 */

const AUTH_MODULE_ROOT = new URL("../../", import.meta.url);

/** The class files of one folder of the module, by name. */
function classFilesIn(folderName: string, fileSuffix: string): readonly string[]
{
    return readdirSync(fileURLToPath(new URL(`${folderName}/`, AUTH_MODULE_ROOT)))
        .filter((fileName) => fileName.endsWith(`${fileSuffix}.ts`))
        .map((fileName) => fileName.slice(0, -".ts".length))
        .sort();
}

describe("voltis/auth export surface", () =>
{
    test("the runtime surface is exactly the deliberate public API: additions and leaks both fail here", () =>
    {
        expect(Object.keys(authBarrel).sort()).toEqual([
            "AllowWritesWhileImpersonatingMiddleware",
            "AlreadyAuthenticatedException",
            "Auth",
            "AuthAlreadyConfiguredError",
            "AuthConfigInvalidError",
            "AuthConfigMissingError",
            "AuthConfiguredTooLateError",
            "AuthError",
            "AuthFrameworkModuleMissingError",
            "AuthInTransactionError",
            "AuthInstallationGap",
            "AuthMailClassError",
            "AuthMailKind",
            "AuthMailNotConfiguredError",
            "AuthMailNotSentError",
            "AuthMailRequestError",
            "AuthManager",
            "AuthNotConfiguredError",
            "AuthNotStartedError",
            "AuthTableMismatchError",
            "AuthTableMissingError",
            "AuthTransactionRefusal",
            "AuthUsersTableError",
            "EmailChangeCodeMail",
            "EmailChangeNoticeMail",
            "EmailChangeReason",
            "EmailChangeRequestOutcome",
            "EmailChangeRequestedEvent",
            "EmailChangeResendOutcome",
            "EmailChangedEvent",
            "EmailTakenException",
            "EmailUnchangedException",
            "EmailUnverifiedException",
            "EmailVerification",
            "EmailVerificationMail",
            "EmailVerifiedEvent",
            "EmailVerifier",
            "FirstPasswordLinkOutcome",
            "FirstPasswordMail",
            "ImpersonationActiveException",
            "ImpersonationEndReason",
            "ImpersonationEndedEvent",
            "ImpersonationEndedException",
            "ImpersonationReadOnlyException",
            "ImpersonationRefusal",
            "ImpersonationRefusedException",
            "ImpersonationRuleMissingError",
            "ImpersonationStartedEvent",
            "IncorrectPasswordException",
            "InvalidAuthOptionError",
            "InvalidCredentialsException",
            "InvalidMagicLinkException",
            "InvalidNewUserError",
            "InvalidResetLinkException",
            "InvalidVerificationCodeException",
            "LoadAuthenticatedUserMiddleware",
            "MagicLinkMail",
            "MagicLinkManager",
            "MagicLinks",
            "NotImpersonatingError",
            "PasswordChangeReason",
            "PasswordChangedEvent",
            "PasswordManager",
            "PasswordResetMail",
            "PasswordResetRequestedEvent",
            "Passwords",
            "PendingEmailChangeCodeState",
            "RefuseWhileImpersonatingMiddleware",
            "RequireAuthenticatedUserMiddleware",
            "RequireGuestMiddleware",
            "RequireVerifiedEmailMiddleware",
            "ReservedUserColumnError",
            "SignInFailedEvent",
            "SignInFailureReason",
            "SignInMethod",
            "SignOutReason",
            "UnknownUserColumnError",
            "UnusableEmailAddressError",
            "UnusablePasswordError",
            "UserCreatedEvent",
            "UserDeletedEvent",
            "UserInsertSkippedError",
            "UserNotFoundError",
            "UserSignedInEvent",
            "UserSignedOutEvent",
            "VerificationCodeState",
            "VerificationSendOutcome",
            "auth",
            "emailVerification",
            "magicLinks",
            "passwords",
            "userColumns",
        ]);
    });

    test("the barrel re-exports the classes the framework uses: one identity, one prototype chain", () =>
    {
        expect(authBarrel.Auth).toBe(Auth);
        expect(authBarrel.AuthManager).toBe(AuthManager);
        expect(authBarrel.Passwords).toBe(Passwords);
        expect(authBarrel.PasswordResetMail).toBe(PasswordResetMail);
        expect(authBarrel.LoadAuthenticatedUserMiddleware).toBe(LoadAuthenticatedUserMiddleware);
        expect(authBarrel.userColumns).toBe(userColumns);
        expect(authBarrel.AuthError).toBe(AuthError);
        expect(new authBarrel.UserCreatedEvent(1, true, false)).toBeInstanceOf(FrameworkEvent);
        expect(new UserCreatedEvent(1, true, false)).toBeInstanceOf(authBarrel.UserCreatedEvent);
        expect(new authBarrel.InvalidCredentialsException()).toBeInstanceOf(ValidationException);
        expect(new InvalidCredentialsException()).toBeInstanceOf(authBarrel.InvalidCredentialsException);
    });

    test.each([
        ["error", "Errors", "Error"],
        ["exception", "Exceptions", "Exception"],
        ["event", "Events", "Event"],
        ["mail base", "Mail", "Mail"],
        ["middleware", "Middleware", "Middleware"],
    ] as const)("every %s in the module's %s folder is on the barrel, so an application can reach each by its class", (_label, folderName, fileSuffix) =>
    {
        const classNames = classFilesIn(folderName, fileSuffix);

        // Guards the guard: a scan that found nothing would agree with any barrel.
        expect(classNames.length).toBeGreaterThanOrEqual(5);
        expect(classNames.filter((className) => className in authBarrel === false)).toEqual([]);
    });

    test("the value sets on the barrel hold the values an event's listener and a call's caller compare against", () =>
    {
        expect(authBarrel.AuthMailKind).toEqual({
            PasswordReset: "password-reset",
            FirstPassword: "first-password",
            EmailVerification: "email-verification",
            MagicLink: "magic-link",
            EmailChangeCode: "email-change-code",
            EmailChangeNotice: "email-change-notice",
        });
        expect(authBarrel.AuthTransactionRefusal.InsideTransaction).toBe("inside-transaction");
    });

    test("the types application code is written against are nameable from the barrel, and carry no runtime key", () =>
    {
        const namedTypes: readonly [
            AuthConfigShape, AuthDeclaration, AuthEmailChangeConfig, AuthImpersonationConfig, AuthInstallationGapReport,
            AuthInstallationStatus, AuthMagicLinksConfig, AuthMailClasses, AuthMailConfig, AuthPagesConfig, AuthPasswordsConfig,
            AuthPruneConfig, AuthStreamsConfig, AuthTypes, AuthUser, AuthUserId, AuthVerificationConfig, ChangeEmailOptions,
            ChangePasswordInput, ChangePasswordOptions, ConfirmEmailChangeOptions, CreateUserOptions, DeleteUserOptions,
            EmailChangeCodeMailProps, EmailChangeNoticeMailProps, EmailChangeRequestReport, EmailChangeResendReport,
            EmailVerificationMailProps, FirstPasswordLinkReport, FirstPasswordMailProps, ImpersonateOptions, ImpersonationRule,
            MagicLinkMailProps, NewUser, PasswordResetMailProps, PendingEmailChange, RequestAuth, RequestEmailChangeInput,
            ReservedUserColumn, ResetPasswordInput, SetPasswordOptions, SignInCredentials, UserColumns, UserColumnsOptions,
            VerificationCodeStatus, VerificationSendReport,
        ] | null = null;

        expect(namedTypes).toBeNull();

        for (const typeName of ["AuthTypes", "AuthUser", "NewUser", "AuthDeclaration", "RequestAuth", "AuthConfigShape", "UserColumns", "PendingEmailChange"])
        {
            expect([typeName, typeName in authBarrel]).toEqual([typeName, false]);
        }
    });

    test("nothing that finds, stores, sends, queues or prunes links, codes and users leaks onto the barrel", () =>
    {
        for (const internalName of [
            "AuthFrameworkModule",
            "AuthLifecycle",
            "AuthSettings",
            "AuthConfigValidator",
            "ConfiguredAuth",
            "SendAuthMailJob",
            "PruneAuthTokensJob",
            "AuthLinkStore",
            "AuthLinkTokenFormat",
            "AuthLinksTable",
            "VerificationCodeStore",
            "VerificationCodeFormat",
            "VerificationCodesTable",
            "AuthMailSender",
            "AuthMailOutbox",
            "AuthMailReadiness",
            "AuthMailProtocol",
            "AuthMailClassReader",
            "AuthTokenPruner",
            "AuthSchemaSql",
            "AuthTableInstaller",
            "AuthTableInspector",
            "AuthInstallationInspector",
            "UsersTable",
            "UsersTableGuard",
            "NewUserInputReader",
            "UserSnapshot",
            "EmailAddressRule",
            "LocalPathRule",
            "ImpersonationState",
            "PasswordSignIn",
            "StoredPasswordCheck",
            "DecoyPasswordHash",
            "UserSessionRevoker",
            "AuthenticatedStreamRegistry",
            "SessionChangeReporter",
            "RequestSessionControl",
            "AuthTransactionGate",
            "EmailAddressChange",
            "SendAuthMailRequestReader",
            "UserIdReferenceColumn",
            "setGlobalAuthManager",
            "getGlobalAuthManager",
        ])
        {
            expect([internalName, internalName in authBarrel]).toEqual([internalName, false]);
        }
    });

    test("the barrel's source names no internal folder, so none of what it keeps inside can be reached through it", () =>
    {
        const barrelSource = readFileSync(fileURLToPath(new URL("main.ts", AUTH_MODULE_ROOT)), "utf-8");

        for (const internalFolder of ["/Internal/", "/FrameworkJobs/", "/Links/", "/Codes/", "/Install/"])
        {
            expect([internalFolder, barrelSource.includes(internalFolder)]).toEqual([internalFolder, false]);
        }
    });

    test("package.json maps './auth' to the module barrel, so userland 'voltis/auth' imports resolve", () =>
    {
        const packageJsonPath = fileURLToPath(new URL("../../../package.json", AUTH_MODULE_ROOT));
        const packageDefinition = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as { readonly exports: Record<string, string> };

        expect(packageDefinition.exports["./auth"]).toBe("./src/modules/Auth/main.ts");
    });
});
