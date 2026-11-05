/**
 * Orders two strings by UTF-16 code unit, as `<` compares them: the
 * same order on every engine and host, unlike `localeCompare()` with no
 * locale, which follows the host's. The compiled class registry lists
 * its classes and module files in this order, and module discovery
 * sorts the files it scans by it, so modules boot in one order in
 * development and in a build.
 */
export function compareByCodeUnits(first: string, second: string): number
{
    if (first < second)
    {
        return -1;
    }

    if (first > second)
    {
        return 1;
    }

    return 0;
}
