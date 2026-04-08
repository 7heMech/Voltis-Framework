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

    while (normalisedPath.length > 1 && normalisedPath.endsWith("/"))
    {
        normalisedPath = normalisedPath.slice(0, -1);
    }

    return normalisedPath;
}

export function joinRoutePaths(prefix: string, path: string): string
{
    const normalisedPrefix = normaliseRoutePath(prefix);
    const normalisedPath = normaliseRoutePath(path);

    // If the prefix is the root path, return the path.
    if (normalisedPrefix === "/")
    {
        return normalisedPath;
    }

    // If the path is the root path, return the prefix.
    if (normalisedPath === "/")
    {
        return normalisedPrefix;
    }

    return normaliseRoutePath(`${normalisedPrefix}/${trimLeadingSlashes(normalisedPath)}`);
}

export function extractRequestPathDetails(requestUrl: string): {
    pathname: string;
    queryString: string;
}
{
    const pathnameStart = resolvePathnameStartIndex(requestUrl);

    if (pathnameStart === -1)
    {
        return {
            pathname: "/",
            queryString: "",
        };
    }

    const queryIndex = requestUrl.indexOf("?", pathnameStart);
    const hashIndex = requestUrl.indexOf("#", pathnameStart);
    const pathnameEnd = resolvePathnameEndIndex(requestUrl, queryIndex, hashIndex);
    const pathname = requestUrl.slice(pathnameStart, pathnameEnd) || "/";
    const queryString = queryIndex === -1
        ? ""
        : requestUrl.slice(queryIndex, hashIndex === -1 ? requestUrl.length : hashIndex);

    return {
        pathname: pathname,
        queryString: queryString,
    };
}

export function hasTrailingSlash(path: string): boolean
{
    return path.length > 1 && path.endsWith("/");
}

function resolvePathnameStartIndex(requestUrl: string): number
{
    const protocolSeparatorIndex = requestUrl.indexOf("://");

    if (protocolSeparatorIndex === -1)
    {
        return requestUrl.startsWith("/") ? 0 : requestUrl.indexOf("/");
    }

    return requestUrl.indexOf("/", protocolSeparatorIndex + 3);
}

function resolvePathnameEndIndex(
    requestUrl: string,
    queryIndex: number,
    hashIndex: number
): number
{
    if (queryIndex === -1 && hashIndex === -1)
    {
        return requestUrl.length;
    }

    if (queryIndex === -1)
    {
        return hashIndex;
    }

    if (hashIndex === -1)
    {
        return queryIndex;
    }

    return Math.min(queryIndex, hashIndex);
}

function trimLeadingSlashes(path: string): string
{
    let trimmedPath = path;

    while (trimmedPath.startsWith("/"))
    {
        trimmedPath = trimmedPath.slice(1);
    }

    return trimmedPath;
}
