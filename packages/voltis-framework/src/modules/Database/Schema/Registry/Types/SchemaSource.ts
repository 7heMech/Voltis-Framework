/**
 * Where a declaration was found: the userland module owning the file
 * (`modules/<Name>/…` → `Name`, `shared/…` → `shared`) and the file's
 * path relative to the app root. Raw text as read off disk; the
 * command sanitises it at the render site.
 */
export type SchemaSource = {
    readonly module: string;
    readonly file: string;
};
