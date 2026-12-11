import type { AuthSettings } from "#voltis/modules/Auth/AuthSettings";
import type { VerificationCodeStore } from "#voltis/modules/Auth/Codes/VerificationCodeStore";
import { AuthPruneOutcome } from "#voltis/modules/Auth/Enums/AuthPruneOutcome";
import { AuthTableMissingError } from "#voltis/modules/Auth/Errors/AuthTableMissingError";
import type { ConfiguredAuth } from "#voltis/modules/Auth/Internal/ConfiguredAuth";
import type { AuthLinkStore } from "#voltis/modules/Auth/Links/AuthLinkStore";
import type { AuthPruneReport } from "#voltis/modules/Auth/Types/AuthPruneReport";

/**
 * Deletes auth's expired links and codes, and the changes of address
 * that have waited `auth.emailChange.pendingExpiry` unconfirmed: what
 * the hourly job and `auth:prune` both run. Each of these already does
 * nothing, since every use checks its age, so a prune only frees
 * space, and removes an address nobody confirmed.
 *
 * It reads nothing in an app that never called `Auth.configure()`: the
 * hourly job is scheduled before any of the app's code runs, so it
 * cannot be left unscheduled for such an app, and must not fail there.
 */
export class AuthTokenPruner
{
    public static readonly displayName: string = "AuthTokenPruner";

    public constructor(
        private readonly configuredAuth: ConfiguredAuth,
        private readonly linkStore: AuthLinkStore,
        private readonly codeStore: VerificationCodeStore,
        private readonly settings: AuthSettings
    ) {}

    public async prune(): Promise<AuthPruneReport>
    {
        if (this.configuredAuth.isConfigured === false)
        {
            return { outcome: AuthPruneOutcome.NotConfigured };
        }

        try
        {
            return {
                outcome: AuthPruneOutcome.Pruned,
                deletedLinkCount: await this.linkStore.deleteExpired(),
                deletedCodeCount: await this.codeStore.deleteExpired({
                    verificationCodeExpiryMs: this.settings.verificationCodeExpiryMs,
                    pendingExpiryMs: this.settings.emailChangePendingExpiryMs,
                    resendAfterMs: this.settings.verificationResendAfterMs,
                }),
            };
        }
        catch (pruneFailure)
        {
            if (pruneFailure instanceof AuthTableMissingError)
            {
                return { outcome: AuthPruneOutcome.TablesMissing, missingTableName: pruneFailure.tableName };
            }

            throw pruneFailure;
        }
    }
}
