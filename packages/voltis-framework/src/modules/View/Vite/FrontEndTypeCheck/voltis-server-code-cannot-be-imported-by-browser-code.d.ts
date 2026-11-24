/*
 * This file is empty on purpose. An application's front-end type-check
 * (`tsconfig.resources.json`) sends every framework path here but
 * `voltis/client` (and `voltis/vite`, for `vite.config.ts`), so that
 * browser code importing server code fails to type-check, with this
 * file's name as the reason.
 *
 * It declares no `import` or `export`, so TypeScript reads it as a
 * script rather than a module, and an import of it fails with: "File
 * '.../voltis-server-code-cannot-be-imported-by-browser-code.d.ts' is not
 * a module." Adding an export would make that import succeed, and
 * removing or renaming the file would too: when a path in `paths` names
 * a file that does not exist, TypeScript resolves the import as normal
 * and finds the framework's server code without an error.
 *
 * The import the message names is in the browser's code, or in a file
 * the browser's code imports, such as a page-path file or a plain type
 * file beside a resource or a request. Those files run in the browser,
 * or are read by it, and the rest of the framework is server code.
 * Import what the browser needs from `voltis/client`, or write it in the
 * plain file itself.
 */
