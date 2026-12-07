import type { VerificationCodeStatus } from 'voltis/auth';
import { Resource } from 'voltis/http';
import type { VerificationCodeJson } from '@modules/Users/Interface/Resources/VerificationCodeJson';

/**
 * Shapes how a verification code stands for the verify page: its state,
 * and the time it stops working as text.
 */
export class VerificationCodeResource extends Resource<VerificationCodeStatus>
{
    public static readonly displayName: string = 'VerificationCodeResource';

    public toJson(codeStatus: VerificationCodeStatus): VerificationCodeJson
    {
        return {
            codeState: codeStatus.codeState,
            codeExpiresAt: codeStatus.codeExpiresAt === null ? null : codeStatus.codeExpiresAt.toIso(),
        };
    }
}
