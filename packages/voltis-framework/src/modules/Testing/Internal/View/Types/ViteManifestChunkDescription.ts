/**
 * One chunk of a Vite build's manifest, as Vite writes it. A test that
 * wants a field the reader does not expect writes the manifest's text
 * itself instead.
 */
export type ViteManifestChunkDescription = {
    readonly file: string;
    readonly src?: string;
    readonly name?: string;
    readonly isEntry?: boolean;
    readonly isDynamicEntry?: boolean;
    readonly imports?: readonly string[];
    readonly dynamicImports?: readonly string[];
    readonly css?: readonly string[];
    readonly assets?: readonly string[];
};
