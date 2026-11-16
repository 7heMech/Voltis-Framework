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

    public static isFrameworkKey(storedKey: string): boolean
    {
        return storedKey.startsWith(SessionFrameworkKeys.PREFIX);
    }
}
