import type { PendingEmailChange } from 'voltis/auth';
import { Resource } from 'voltis/http';
import type { PendingEmailChangeJson } from '@modules/Users/Interface/Resources/PendingEmailChangeJson';

/**
 * Shapes a waiting change of email address for the account page: the
 * new address, how its code stands, and the two times as text.
 */
export class PendingEmailChangeResource extends Resource<PendingEmailChange>
{
    public static readonly displayName: string = 'PendingEmailChangeResource';

    public toJson(pendingChange: PendingEmailChange): PendingEmailChangeJson
    {
        return {
            email: pendingChange.email,
            codeState: pendingChange.codeState,
            codeExpiresAt: pendingChange.codeExpiresAt === null ? null : pendingChange.codeExpiresAt.toIso(),
            expiresAt: pendingChange.expiresAt.toIso(),
        };
    }
}
