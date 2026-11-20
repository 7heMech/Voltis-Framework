/**
 * Why `BrowserImportGuard` refused an import: what the imported path
 * is, as its message names it, and whether the path is the framework's,
 * which adds the rule for what the browser's code can import from it.
 */
export type ServerImportRefusal = {
    readonly description: string;
    readonly isFramework: boolean;
};
