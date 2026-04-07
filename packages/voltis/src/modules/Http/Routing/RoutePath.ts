export function normaliseRoutePath(path: string): string
{
    if (path.length === 0)
    {
        return "/";
    }

    let normalisedPath = path;

    if (!normalisedPath.startsWith("/"))
    {
        normalisedPath = `/${normalisedPath}`;
    }

    if (normalisedPath.length > 1 && normalisedPath.endsWith("/"))
    {
        normalisedPath = normalisedPath.slice(0, -1);
    }

    return normalisedPath;
}
