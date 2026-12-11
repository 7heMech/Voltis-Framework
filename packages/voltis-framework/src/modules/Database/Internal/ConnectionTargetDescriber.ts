import type { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import type { ResolvedConnectionTarget } from "#voltis/modules/Database/Types/ResolvedConnectionTarget";

/**
 * The single owner of human-readable connection-target strings.
 * Passwords never appear anywhere the framework writes — error
 * messages, log entries, boot output — so every rendering of a target
 * goes through here and comes back redacted
 * (`postgres://voltis:***@localhost:5432/voltis_dev`). Rendering a
 * target any other way is a leak waiting to happen.
 */
export class ConnectionTargetDescriber
{
    public static describeTarget(target: ResolvedConnectionTarget): string
    {
        const credentialPart = target.password === null
            ? target.username
            : `${target.username}:***`;

        return `postgres://${credentialPart}@${target.host}:${target.port}/${target.database}`;
    }

    /**
     * For failures before a target exists — a malformed URL, missing
     * fields — where only the config entry's identity can be named.
     */
    public static describeUnresolvedEntry(connectionName: string, side: ConnectionSide): string
    {
        return `connection '${connectionName}' (${side})`;
    }
}
