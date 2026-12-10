/**
 * Intentional `export default class` — **not** the recommended Voltis userland style.
 *
 * Framework conventions prefer named exports only. This file is a deliberate
 * exception: it exists so DependencyMapCompiler integration tests can verify
 * that a real on-disk module using `export default class` is classified as the
 * DEFAULT export kind. Extractor-level coverage exists elsewhere; this keeps one
 * end-to-end fixture path for the full compile pipeline.
 */

// eslint-disable-next-line no-restricted-syntax -- the default export is the shape under test, as the docblock above says
export default class DefaultExportService
{
}
