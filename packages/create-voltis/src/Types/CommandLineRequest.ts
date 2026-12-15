/**
 * What a command line asks `create-voltis` to do. `projectName` is `null`
 * when the command line names no project, and the command then asks for
 * one; `voltisSource` is `null` when no `--voltis` option was given, and
 * the new app then declares the range of the command's own minor.
 */
export type CommandLineRequest =
    | {
        readonly kind: "create";
        readonly projectName: string | null;
        readonly shouldInstall: boolean;
        readonly voltisSource: string | null;
    }
    | { readonly kind: "help" }
    | { readonly kind: "version" }
    | { readonly kind: "refused"; readonly reason: string };
