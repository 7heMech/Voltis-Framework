/**
 * The `code` a file-system call's error carries (`ENOENT`, `EEXIST`), or
 * `null` when the failure carries none.
 */
export function fileSystemErrorCodeOf(failure: unknown): string | null
{
    if (typeof failure !== "object" || failure === null)
    {
        return null;
    }

    const code: unknown = (failure as { readonly code?: unknown }).code;

    return typeof code === "string" ? code : null;
}
