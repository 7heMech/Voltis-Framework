import { lstat, realpath } from "node:fs/promises";
import { Instant } from "#voltis/modules/DateTime/Instant";
import type { LocalFileDescription } from "#voltis/modules/Storage/Types/LocalFileDescription";

/**
 * Internal, and still in progress. It holds only what serving the files
 * of an application's `public/` folder and reading a mail's attachments
 * need, and is not exported from `voltis/storage`. The Storage module's
 * full file API, which application code will use, is still to be built.
 *
 * TODO: grow this into the Storage module's public file API.
 *
 * One file on the local disk, by its absolute path: what is there now,
 * its media type, and its content, as the body of a response or as bytes.
 *
 * It is the framework's one wrapper around `Bun.file()`. Nothing is read
 * when it is built, so holding one says nothing about whether the file
 * exists: `describe()` asks the disk each time it is called.
 */
export class LocalFile
{
    public static readonly displayName: string = "LocalFile";

    // The error codes the disk gives for a path that names no file.
    private static readonly NO_SUCH_FILE_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

    private readonly absolutePath: string;

    public constructor(absolutePath: string)
    {
        this.absolutePath = absolutePath;
    }

    public get path(): string
    {
        return this.absolutePath;
    }

    /**
     * What is at the path now. `found` is a regular file only: a
     * directory is `missing`, and so is a symbolic link, which is read
     * as the link itself and never followed, so a link put where a file
     * was cannot hand out the file it points to. Any failure but "no
     * such file", a permission error say, is thrown.
     */
    public async describe(): Promise<LocalFileDescription>
    {
        try
        {
            const status = await lstat(this.absolutePath);

            if (status.isFile() === false)
            {
                return { outcome: "missing" };
            }

            return {
                outcome: "found",
                sizeInBytes: status.size,
                modifiedAt: Instant.fromEpochMilliseconds(Math.floor(status.mtimeMs)),
            };
        }
        catch (statusError)
        {
            if (LocalFile.isNoSuchFileError(statusError))
            {
                return { outcome: "missing" };
            }

            throw statusError;
        }
    }

    /**
     * The path the file is reached at once every symbolic link on the
     * way to it is followed, the file's own included, or `null` when
     * nothing is there. A caller that holds a path with no link on it
     * gets the same path back, so comparing the two tells it whether a
     * link has been put on the path since. Any failure but "no such
     * file" is thrown.
     */
    public async realPath(): Promise<string | null>
    {
        try
        {
            return await realpath(this.absolutePath);
        }
        catch (resolveError)
        {
            if (LocalFile.isNoSuchFileError(resolveError))
            {
                return null;
            }

            throw resolveError;
        }
    }

    /**
     * The file's media type, read from its extension, without
     * parameters: `text/css`, `image/png`. A file with an extension that
     * names no type is `application/octet-stream`.
     */
    public get mediaType(): string
    {
        const declaredType = Bun.file(this.absolutePath).type;
        const parametersStart = declaredType.indexOf(";");

        return (parametersStart === -1 ? declaredType : declaredType.slice(0, parametersStart)).trim();
    }

    /**
     * Whether the file's type is text, which is sent with a charset:
     * the types Bun itself declares one for, such as CSS, JavaScript,
     * HTML, JSON and plain text. SVG is not among them: Bun gives it
     * no charset, and a browser reads it as UTF-8 by XML's own rule.
     */
    public get isText(): boolean
    {
        return Bun.file(this.absolutePath).type.includes("charset=");
    }

    /**
     * The file's content as a response body. Bun sends it from the disk
     * without reading it into memory, and answers a `Range` request for
     * part of it itself.
     */
    public body(): Blob
    {
        return Bun.file(this.absolutePath);
    }

    /**
     * The file's content as a stream of the whole file, for a response
     * that must send all of it whatever range the request asks for.
     */
    public stream(): ReadableStream<Uint8Array>
    {
        return Bun.file(this.absolutePath).stream();
    }

    /**
     * The file's whole content, read into memory. For a file whose size
     * is the caller's to answer for, such as a mail's attachment.
     */
    public async bytes(): Promise<Uint8Array>
    {
        return await Bun.file(this.absolutePath).bytes();
    }

    private static isNoSuchFileError(statusError: unknown): boolean
    {
        const code = (statusError as { readonly code?: unknown } | null)?.code;

        return typeof code === "string" && LocalFile.NO_SUCH_FILE_CODES.has(code);
    }
}
