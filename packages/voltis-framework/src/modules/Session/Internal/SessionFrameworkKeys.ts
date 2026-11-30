/**
 * The keys the framework keeps for itself among a session's stored
 * values. Each starts with `$`, which no schema's namespace can, so a
 * module's values never meet them.
 */
export class SessionFrameworkKeys
{
    public static readonly displayName: string = "SessionFrameworkKeys";

    /** What every framework key starts with. */
    public static readonly PREFIX: string = "$";

    /** The keys flashed during this request, readable on the next one too. */
    public static readonly FLASHED_NOW: string = "$flashed_now";

    /** The keys flashed during the request before, removed when this one ends. */
    public static readonly FLASHED_BEFORE: string = "$flashed_before";

    public static readonly ERRORS: string = "$errors";

    public static readonly OLD_INPUT: string = "$old_input";

    public static readonly CSRF_TOKEN: string = "$csrf_token";

    /**
     * How many times the session's user had been signed out everywhere
     * when the session was established. The Auth module keeps it here,
     * through `FrameworkSessionValues`, and a session stops working once
     * its user's own count has gone past it.
     */
    public static readonly AUTH_SESSIONS_INVALIDATED_COUNT: string = "$auth_sessions_invalidated_count";

    /** The keys another framework module keeps a value under. */
    private static readonly KEYS_OF_OTHER_MODULES: ReadonlySet<string> = new Set([
        SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_COUNT,
    ]);

    public static isFrameworkKey(storedKey: string): boolean
    {
        return storedKey.startsWith(SessionFrameworkKeys.PREFIX);
    }

    /**
     * Whether `storedKey` is one another framework module keeps a value
     * under, and so one `FrameworkSessionValues` reads and writes. The
     * session's own keys, such as its CSRF token, are not.
     */
    public static isKeptForAnotherModule(storedKey: string): boolean
    {
        return SessionFrameworkKeys.KEYS_OF_OTHER_MODULES.has(storedKey);
    }
}
