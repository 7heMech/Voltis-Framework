import type { Context } from "#voltis/modules/Http/Context";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import type { PublicFile } from "#voltis/modules/Http/PublicFiles/Types/PublicFile";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import { AssetPaths } from "#voltis/modules/View/Assets/AssetPaths";

/**
 * Writes one public file onto a request's response: its type, a
 * validator, its cache headers, and either the file as the body or a
 * `304` when the client already holds it.
 */
export class PublicFileResponder
{
    public static readonly displayName: string = "PublicFileResponder";

    /**
     * For a file under `/build/`, whose name carries a hash of its
     * content: any cache may keep it for a year without asking again,
     * since a changed file has another name.
     */
    public static readonly IMMUTABLE_CACHE_CONTROL: string = "public, max-age=31536000, immutable";

    /**
     * For every other public file: any cache may keep it, and asks
     * whether it has changed before each use, which a `304` answers.
     */
    public static readonly REVALIDATED_CACHE_CONTROL: string = "public, no-cache";

    private static readonly TEXT_CHARSET: string = "; charset=utf-8";

    /**
     * Answer `context`'s request with `publicFile`, as it was found on
     * disk a moment ago: `sizeInBytes` and `modifiedAt` are what its
     * validators are made from.
     *
     * A conditional request is judged first, so a client that holds the
     * file gets a `304` whatever else it asks. A `HEAD` gets the headers
     * of the `GET`, its length included, and no body. A `Range` request
     * is answered by Bun, from the file body, with a `206`; when the
     * request ties its range to a version of the file with `If-Range`
     * and that is not the version on disk, the whole file is sent.
     */
    public respond(context: Context, publicFile: PublicFile, sizeInBytes: number, modifiedAt: Instant): void
    {
        const request = context.request;
        const response = context.response;
        const file = publicFile.file;

        response
            .setStatus(HttpStatus.OK)
            .setContentType(file.isText ? `${file.mediaType}${PublicFileResponder.TEXT_CHARSET}` : file.mediaType)
            .etag(PublicFileResponder.validatorOf(sizeInBytes, modifiedAt), { weak: true })
            .lastModified(modifiedAt)
            .setHeader("Cache-Control", PublicFileResponder.cacheControlFor(publicFile.urlPath));

        if (response.isNotModified(request, { convertToNotModified: true }))
        {
            return;
        }

        if (request.isHead())
        {
            // The kernel sends a HEAD response with no body, which would
            // give it a length of zero, so the file's length is written here.
            response.setHeader("Content-Length", String(sizeInBytes));

            return;
        }

        if (PublicFileResponder.asksForARangeOfAnotherVersion(context, modifiedAt))
        {
            // A stream is not a body Bun cuts a range from, so the whole
            // file goes, as a 200.
            response.setBody(file.stream());

            return;
        }

        response.setBody(file.body());
    }

    /**
     * A weak validator: the file's size and modification time say it is
     * very likely the same file, not that every byte is the same.
     */
    private static validatorOf(sizeInBytes: number, modifiedAt: Instant): string
    {
        return `${sizeInBytes.toString(16)}-${modifiedAt.toEpochMilliseconds().toString(16)}`;
    }

    private static cacheControlFor(urlPath: string): string
    {
        // The front-end build's folder, whose file names carry a hash of
        // their content. The Vite plugin writes the build there and
        // addresses it by the same path.
        return urlPath.startsWith(AssetPaths.BUILD_URL_PATH)
            ? PublicFileResponder.IMMUTABLE_CACHE_CONTROL
            : PublicFileResponder.REVALIDATED_CACHE_CONTROL;
    }

    /**
     * Whether the request asks for a range and names, in `If-Range`, a
     * version of the file other than the one on disk. A client sends
     * that header to resume a download: the range is good only if the
     * file has not changed, and otherwise it wants the whole file.
     *
     * `If-Range` matches only a date equal to the file's `Last-Modified`.
     * An entity tag there never matches, since the comparison must be a
     * strong one and the file's validator is weak.
     */
    private static asksForARangeOfAnotherVersion(context: Context, modifiedAt: Instant): boolean
    {
        const ifRange = context.request.header("If-Range");

        if (context.request.header("Range") === null || ifRange === null)
        {
            return false;
        }

        return ifRange.trim() !== modifiedAt.toHttpDate();
    }
}
