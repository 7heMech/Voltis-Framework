import { Resource } from 'voltis/http';
import type { SessionSummary } from 'voltis/session';

// One of a user's signed-in devices, for a "your devices" page. The user
// agent and IP address come from the client, so a page renders them as
// untrusted text.
export class SessionDeviceResource extends Resource<SessionSummary>
{
    public static readonly displayName: string = 'SessionDeviceResource';

    public toJson(summary: SessionSummary)
    {
        return {
            id: summary.id,
            type: summary.device?.type ?? null,
            browser: summary.device?.browserName ?? null,
            operatingSystem: summary.device?.operatingSystemName ?? null,
            ipAddress: summary.ipAddress,
            signedInAt: summary.createdAt,
            lastActiveAt: summary.lastActivityAt,
            expiresAt: summary.expiresAt,
        };
    }
}
