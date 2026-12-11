import type { ClassExportKind } from "#voltis/modules/Container/Types/ClassMetadata";
import type { ArgumentKind } from "#voltis/modules/Console/Signature/SignatureDefinitions";

export type SerialisedSignatureArgument = {
    readonly name: string;
    readonly kind: ArgumentKind;
    readonly required: boolean;
    readonly defaultValue: string | null;
    readonly description: string | null;
};

export type SerialisedSignatureOption = {
    readonly name: string;
    readonly shortcut: string | null;
    readonly takesValue: boolean;
    readonly array: boolean;
    readonly required: boolean;
    readonly defaultValue: string | null;
    readonly description: string | null;
};

export type SerialisedCommandSignature = {
    readonly arguments: readonly SerialisedSignatureArgument[];
    readonly options: readonly SerialisedSignatureOption[];
};

/**
 * One discovered userland command as stored in the manifest: enough to
 * list it, render its help, and parse its argv — without loading the
 * class — plus the canonical `classKey` (`path#ClassName`) that
 * resolves the constructor at dispatch time (dev: dynamic import;
 * prod: compiled class registry, identity-keyed, minification-safe).
 */
export type CommandManifestCommand = {
    readonly commandName: string;
    readonly description: string | null;
    readonly classKey: string;
    readonly className: string;
    readonly exportKind: ClassExportKind;
    readonly registryNamedExportIdentifier: string;
    readonly promptForMissingInput: boolean;
    readonly signature: SerialisedCommandSignature;
};

export type CommandManifestFileEntry = {
    readonly fileRelativePath: string;
    readonly sha256Hash: string;
    readonly commands: readonly CommandManifestCommand[];
};

export type CommandManifestFile = {
    readonly schemaVersion: number;
    readonly basePath: string;
    readonly entries: readonly CommandManifestFileEntry[];
};

/**
 * Schema version for the on-disk command manifest cache. Written into
 * every cache file and checked on read; a mismatch discards the cache
 * and re-extracts from source. Bump whenever the payload shape above
 * changes — per-file SHA-256 hashes already handle source-code
 * invalidation, so pure userland edits never need a bump.
 */
export const commandManifestSchemaVersion = 1;
