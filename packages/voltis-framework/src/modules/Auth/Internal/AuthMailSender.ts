import type { VerificationCodeStore } from "@voltis/modules/Auth/Codes/VerificationCodeStore";
import { VerificationCodeFormat } from "@voltis/modules/Auth/Codes/VerificationCodeFormat";
import type { AuthSettings } from "@voltis/modules/Auth/AuthSettings";
import { AuthLinkKind } from "@voltis/modules/Auth/Enums/AuthLinkKind";
import { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import { AuthMailSendOutcome } from "@voltis/modules/Auth/Enums/AuthMailSendOutcome";
import { VerificationCodePurpose } from "@voltis/modules/Auth/Enums/VerificationCodePurpose";
import { AuthFrameworkModuleMissingError } from "@voltis/modules/Auth/Errors/AuthFrameworkModuleMissingError";
import { AuthError } from "@voltis/modules/Auth/Errors/AuthError";
import { AuthMailNotConfiguredError } from "@voltis/modules/Auth/Errors/AuthMailNotConfiguredError";
import { AuthMailNotSentError } from "@voltis/modules/Auth/Errors/AuthMailNotSentError";
import { PasswordResetRequestedEvent } from "@voltis/modules/Auth/Events/PasswordResetRequestedEvent";
import type { AuthLinkAddress, LinkMailKind } from "@voltis/modules/Auth/Internal/AuthLinkAddress";
import type { ConfiguredAuth } from "@voltis/modules/Auth/Internal/ConfiguredAuth";
import { SendAuthMailRequestReader } from "@voltis/modules/Auth/Internal/SendAuthMailRequestReader";
import type { AuthLinkStore } from "@voltis/modules/Auth/Links/AuthLinkStore";
import { AuthMailProtocol } from "@voltis/modules/Auth/Mail/AuthMailProtocol";
import type { LockedUserRow } from "@voltis/modules/Auth/Types/LockedUserRow";
import type { NewVerificationCode } from "@voltis/modules/Auth/Types/NewVerificationCode";
import type { SendAuthMailRequest } from "@voltis/modules/Auth/Types/SendAuthMailRequest";
import { Instant } from "@voltis/modules/DateTime/Instant";
import type { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import { ThrownValueDescriber } from "@voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { log } from "@voltis/modules/Logging/Helpers/log";
import type { MailManager } from "@voltis/modules/Mail/MailManager";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/** An auth email that carries a code the user types in. */
type CodeMailKind = typeof AuthMailKind.EmailVerification | typeof AuthMailKind.EmailChangeCode;

/**
 * One email to send, with what had to be made for it before the user's
 * row is locked: the code of an email that carries one, whose hashing
 * takes a moment the lock should not be held for.
 */
type PreparedMail =
    | { readonly mailKind: CodeMailKind; readonly newCode: NewVerificationCode }
    | { readonly mailKind: LinkMailKind };

/** The link or code made for one email, kept until the email has been handed to the mailer. */
type IssuedSecret =
    | {
        readonly kind: "link";

        /** The email the link is for, which decides the page it opens. */
        readonly mailKind: LinkMailKind;
        readonly linkKind: AuthLinkKind;
        readonly linkId: string;
        readonly token: string;
    }
    | {
        readonly kind: "code";

        /** The email the code is for, which decides what its mail class is handed. */
        readonly mailKind: CodeMailKind;
        readonly codeId: string;
        readonly code: string;
    };

/** What making an email's link or code under the user's row lock came to. */
type SecretIssue =
    | {
        readonly outcome: "issued";
        readonly userId: SessionUserId;
        readonly emailAddress: string;
        readonly expiresAt: Instant;
        readonly secret: IssuedSecret;
    }
    | { readonly outcome: "refused"; readonly reason: Exclude<AuthMailSendOutcome, typeof AuthMailSendOutcome.Sent> };

/**
 * The one class that sends an auth email. Given which email and the
 * user's id, it makes the email's link or code, and sends the mail
 * class the app named for that email to the user's address. The code
 * for a change of address goes to the address the change is to, which
 * the waiting change's row holds, and the notice of a change goes to
 * the address the account had, which its request carries.
 *
 * - **The link or code is made here, by whatever sends the email:** a
 *   queue worker when auth mail is queued, and the calling request
 *   otherwise. A token, a code or a link is therefore never a queued
 *   job's data, and is never stored anywhere but as a hash.
 * - **It is made under a lock on the user's row,** where the user is
 *   judged too: nothing is made for a user who is gone, for a
 *   verification of an address already verified, for a magic link to an
 *   address that is not verified, for a first password of an account
 *   that has one, for a user who was sent a link or code of that kind
 *   less than its `resendAfter` setting ago, or for a change of
 *   address that no longer waits for a code.
 * - **A send that fails leaves nothing that can be used, and is thrown
 *   as `AuthMailNotSentError`.** A link or a verification code is
 *   deleted first, so it does not count towards the wait before the
 *   person can ask again. A change of address is kept with its code
 *   removed and the failure recorded, so a page can say its code could
 *   not be sent, and it does not count towards that wait either. The
 *   error holds what the mailer threw as its cause. An error of the
 *   Auth module's own, such as a missing framework module, is thrown as
 *   it is.
 * - **No log record and no error of its own holds the token, the code
 *   or the link.**
 */
export class AuthMailSender
{
    public static readonly displayName: string = "AuthMailSender";

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly linkStore: AuthLinkStore,
        private readonly codeStore: VerificationCodeStore,
        private readonly linkAddress: AuthLinkAddress,
        private readonly settings: AuthSettings,
        private readonly mailManager: MailManager | null,
        private readonly frameworkEvents: FrameworkEventDispatcher
    ) {}

    /**
     * Sends the email a queued job was handed, and answers the request
     * as it was read with what was done about it. The job's payload
     * comes from the queue's tables, so it is read as untrusted first:
     * one that is not what the framework queues throws
     * `AuthMailRequestError`, and nothing is sent.
     */
    public async sendQueued(payload: unknown): Promise<{ readonly request: SendAuthMailRequest; readonly sendOutcome: AuthMailSendOutcome }>
    {
        const request = SendAuthMailRequestReader.read(payload, this.configuredAuth.usersTable("A queued auth email"));

        return { request: request, sendOutcome: await this.send(request) };
    }

    /**
     * Sends the auth email `request` names, and answers what it did.
     * An id the users table's key could not hold names no user.
     */
    public async send(request: SendAuthMailRequest): Promise<AuthMailSendOutcome>
    {
        const mailKind = request.kind;
        const usersTable = this.configuredAuth.usersTable("An auth email");
        const mailClass = this.configuredAuth.mailClassFor(mailKind);

        if (mailClass === null)
        {
            throw new AuthMailNotConfiguredError(
                "The auth mail sender",
                mailKind,
                AuthMailProtocol.declarationKeyOf(mailKind),
                AuthMailProtocol.baseClassNameOf(mailKind)
            );
        }

        if (this.mailManager === null)
        {
            throw new AuthFrameworkModuleMissingError("Mail", "Auth sends its emails through the Mail module");
        }

        const mailManager = this.mailManager;

        // The notice needs nothing made and no row read: it reports a
        // change that has been made, to an address the request carries.
        if (request.kind === AuthMailKind.EmailChangeNotice)
        {
            try
            {
                await mailManager.to(request.previousEmail).send(mailClass, {
                    newEmail: request.newEmail,
                    changedAt: Instant.fromEpochMilliseconds(request.changedAtMs),
                });
            }
            catch (sendFailure)
            {
                throw sendFailure instanceof AuthError ? sendFailure : new AuthMailNotSentError(mailKind, sendFailure);
            }

            return AuthMailSendOutcome.Sent;
        }

        const preparedMail: PreparedMail = request.kind === AuthMailKind.EmailVerification || request.kind === AuthMailKind.EmailChangeCode
            ? { mailKind: request.kind, newCode: await this.codeStore.makeCode() }
            : { mailKind: request.kind };
        const issue = await usersTable.lockRow(request.userId, async (lockedUser) => await this.issueSecretFor(preparedMail, lockedUser));

        if (issue.outcome === "refused")
        {
            return issue.reason;
        }

        try
        {
            await mailManager.to(issue.emailAddress).send(mailClass, await this.mailPropsFor(issue.secret, issue.expiresAt));
        }
        catch (sendFailure)
        {
            await this.withdrawUnsentSecret(issue.userId, issue.secret);

            throw sendFailure instanceof AuthError ? sendFailure : new AuthMailNotSentError(mailKind, sendFailure);
        }

        if (mailKind === AuthMailKind.PasswordReset)
        {
            await this.frameworkEvents.dispatch(new PasswordResetRequestedEvent(issue.userId));
        }

        return AuthMailSendOutcome.Sent;
    }

    /**
     * Makes the email's link or code for a locked user, or says why
     * none is made for them.
     */
    private async issueSecretFor(preparedMail: PreparedMail, lockedUser: LockedUserRow | null): Promise<SecretIssue>
    {
        if (lockedUser === null)
        {
            return { outcome: "refused", reason: AuthMailSendOutcome.UserGone };
        }

        switch (preparedMail.mailKind)
        {
            case AuthMailKind.EmailVerification:
                return lockedUser.emailVerifiedAt !== null
                    ? { outcome: "refused", reason: AuthMailSendOutcome.AlreadyVerified }
                    : await this.issueCodeFor(lockedUser, preparedMail.newCode);
            case AuthMailKind.EmailChangeCode:
                return await this.issueAddressChangeCodeFor(lockedUser, preparedMail.newCode);
            case AuthMailKind.MagicLink:
                return lockedUser.emailVerifiedAt === null
                    ? { outcome: "refused", reason: AuthMailSendOutcome.NotVerified }
                    : await this.issueLinkFor(
                        lockedUser,
                        preparedMail.mailKind,
                        AuthLinkKind.MagicLink,
                        this.settings.magicLinkExpiryMs,
                        this.settings.magicLinkResendAfterMs
                    );
            case AuthMailKind.FirstPassword:
                return lockedUser.hasPassword
                    ? { outcome: "refused", reason: AuthMailSendOutcome.AlreadyHasPassword }
                    : await this.issueLinkFor(
                        lockedUser,
                        preparedMail.mailKind,
                        AuthLinkKind.PasswordReset,
                        this.settings.firstPasswordLinkExpiryMs,
                        this.settings.resetLinkResendAfterMs
                    );
            case AuthMailKind.PasswordReset:
                return await this.issueLinkFor(
                    lockedUser,
                    preparedMail.mailKind,
                    AuthLinkKind.PasswordReset,
                    this.settings.resetLinkExpiryMs,
                    this.settings.resetLinkResendAfterMs
                );
        }
    }

    private async issueLinkFor(
        lockedUser: LockedUserRow,
        mailKind: LinkMailKind,
        linkKind: AuthLinkKind,
        lifetimeMs: number,
        resendAfterMs: number
    ): Promise<SecretIssue>
    {
        const issuedLink = await this.linkStore.issue(lockedUser, linkKind, lifetimeMs, resendAfterMs);

        if (issuedLink.outcome === "too-soon")
        {
            return { outcome: "refused", reason: AuthMailSendOutcome.TooSoon };
        }

        return {
            outcome: "issued",
            userId: lockedUser.id,
            emailAddress: lockedUser.emailAddress,
            expiresAt: issuedLink.expiresAt,
            secret: { kind: "link", mailKind: mailKind, linkKind: linkKind, linkId: issuedLink.linkId, token: issuedLink.token },
        };
    }

    private async issueCodeFor(lockedUser: LockedUserRow, newCode: NewVerificationCode): Promise<SecretIssue>
    {
        const issuedCode = await this.codeStore.issue(
            lockedUser,
            VerificationCodePurpose.VerifyCurrentAddress,
            newCode,
            this.settings.verificationCodeExpiryMs,
            this.settings.verificationResendAfterMs
        );

        if (issuedCode.outcome === "too-soon")
        {
            return { outcome: "refused", reason: AuthMailSendOutcome.TooSoon };
        }

        return {
            outcome: "issued",
            userId: lockedUser.id,
            emailAddress: lockedUser.emailAddress,
            expiresAt: issuedCode.expiresAt,
            secret: { kind: "code", mailKind: AuthMailKind.EmailVerification, codeId: issuedCode.codeId, code: newCode.code },
        };
    }

    /**
     * Issues the code of the user's pending change of address, to be
     * mailed to the address the change is to. The wait for the next
     * code was checked when the change, or its new code, was asked for.
     */
    private async issueAddressChangeCodeFor(lockedUser: LockedUserRow, newCode: NewVerificationCode): Promise<SecretIssue>
    {
        const issuedCode = await this.codeStore.issueAddressChangeCode(
            lockedUser,
            newCode,
            this.settings.verificationCodeExpiryMs,
            this.settings.emailChangePendingExpiryMs
        );

        if (issuedCode.outcome === "no-change-waiting")
        {
            return { outcome: "refused", reason: AuthMailSendOutcome.NoChangeWaiting };
        }

        return {
            outcome: "issued",
            userId: lockedUser.id,
            emailAddress: issuedCode.emailAddress,
            expiresAt: issuedCode.expiresAt,
            secret: { kind: "code", mailKind: AuthMailKind.EmailChangeCode, codeId: issuedCode.codeId, code: newCode.code },
        };
    }

    /**
     * What the app's mail class is handed: the link's address or the
     * code, and when it stops working.
     */
    private async mailPropsFor(secret: IssuedSecret, expiresAt: Instant): Promise<object>
    {
        if (secret.kind === "code")
        {
            const displayedCode = VerificationCodeFormat.formatForDisplay(secret.code);

            return secret.mailKind === AuthMailKind.EmailVerification
                ? { code: displayedCode, expiresAt: expiresAt, verifyUrl: await this.linkAddress.ofVerifyEmailPage() }
                : { code: displayedCode, expiresAt: expiresAt };
        }

        const linkUrl = await this.linkAddress.of(secret.mailKind, secret.token);

        switch (secret.mailKind)
        {
            case AuthMailKind.PasswordReset:
                return { resetUrl: linkUrl, expiresAt: expiresAt };
            case AuthMailKind.FirstPassword:
                return { setPasswordUrl: linkUrl, expiresAt: expiresAt };
            case AuthMailKind.MagicLink:
                return { signInUrl: linkUrl, expiresAt: expiresAt };
        }
    }

    /**
     * Takes back what was made for an email that could not be sent, so
     * that nothing unsent can be used or counts towards the wait before
     * the person can ask again. A link or a verification code is
     * deleted. A change of address keeps its row, with the code removed
     * and the time of the failure, so that a page can say its code
     * could not be sent.
     *
     * A failure here is logged and not thrown: the send's own failure
     * is what the caller is told.
     */
    private async withdrawUnsentSecret(userId: SessionUserId, secret: IssuedSecret): Promise<void>
    {
        try
        {
            if (secret.kind === "link")
            {
                await this.linkStore.deleteById(secret.linkKind, secret.linkId);
            }
            else if (secret.mailKind === AuthMailKind.EmailChangeCode)
            {
                await this.codeStore.recordFailedSendOf(secret.codeId);
            }
            else
            {
                await this.codeStore.deleteById(secret.codeId);
            }
        }
        catch (withdrawalFailure)
        {
            log().channel("Auth").error(
                "An auth email could not be sent, and the link or code made for it could not be taken back either. It " +
                "was never sent to anyone, so nobody can use it. Until the resendAfter setting for that kind of email has " +
                "passed, the user's next request for one sends nothing, and a change of address it was for reads as " +
                "waiting for a code that never arrives.",
                {
                    userId: userId,
                    error: ThrownValueDescriber.messageOf(withdrawalFailure),
                    stack: ThrownValueDescriber.stackOf(withdrawalFailure),
                }
            );
        }
    }
}
