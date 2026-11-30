/**
 * Channel names reserved for the framework itself.
 *
 * These names appear in framework-emitted log records (e.g. Kernel boot
 * progress, HTTP request errors). Userland must not declare them in
 * `config('logging.channels')` or as `logging.default` — `LoggerConfigurator`
 * rejects collisions at boot time with a {@link LoggerError}.
 *
 * Users that want to quiet framework noise should set `logging.framework.level`
 * instead, which applies a level threshold to every framework channel as a
 * group without granting them control over individual reserved names.
 *
 * Any channel framework code emits on must be listed here, or it escapes both
 * protections above: `Logger.channel()` accepts any string, so an unreserved
 * name is silently userland-configurable and invisible to the group threshold.
 * `FrameworkChannelCoverage.test.ts` scans the real source tree and fails both
 * when an emitted channel is missing from this set and when framework code logs
 * without naming a channel at all (`log().info(...)` dispatches from
 * `logging.default` — the userland channel). The reverse does not hold — names
 * may be reserved ahead of the code that will emit on them.
 */
export const FRAMEWORK_CHANNELS: ReadonlySet<string> = new Set<string>([
    "Application",
    "Kernel",
    "Console",
    "HTTP",
    "Router",
    "Container",
    "Server",
    "Encryption",
    "Hashing",
    "Database",
    "Queue",
    "Events",
    "Session",
    "View",
    "Mail",
    "Auth",
]);

export function isFrameworkChannel(channelName: string): boolean
{
    return FRAMEWORK_CHANNELS.has(channelName);
}
