/**
 * Thrown when `v.file()` is called, or a `FileField` is built some
 * other way. File-upload validation is not supported yet, and a file
 * field that accepted any object would let an application believe its
 * uploads were checked when they were not, so the field refuses to be
 * built at all.
 *
 * This is a mistake in the application's code, not a failed
 * validation: it is not a `ValidationException`, so the HTTP layer
 * answers it as a server error rather than a 422.
 */
export class FileFieldNotSupportedError extends Error
{
    public static readonly displayName: string = "FileFieldNotSupportedError";

    public constructor()
    {
        super(
            "v.file() is not supported yet: file-upload validation is planned for a future release. " +
            "Until then, leave the file out of the schema, read it with request.body.get(), which gives the File the browser sent, " +
            "and check its size and type in your own code."
        );
        this.name = "FileFieldNotSupportedError";
    }
}
