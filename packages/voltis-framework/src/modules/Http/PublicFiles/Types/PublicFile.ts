import type { LocalFile } from "#voltis/modules/Storage/LocalFile";

/** One file of the application's public folder, and the URL path it is served at. */
export type PublicFile = {
    readonly urlPath: string;
    readonly file: LocalFile;
};
