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
 */
export const FRAMEWORK_CHANNELS: ReadonlySet<string> = new Set<string>([
    "Application",
    "Kernel",
    "HTTP",
    "Router",
    "Container",
    "Server",
]);

export function isFrameworkChannel(channelName: string): boolean
{
    return FRAMEWORK_CHANNELS.has(channelName);
}
