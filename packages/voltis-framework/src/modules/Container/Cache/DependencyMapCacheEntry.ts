import type { ClassExportKind } from "@voltis/modules/Container/Types/ClassMetadata";

export type SerialisedParameterMetadata = {
    readonly name: string;
    readonly declaredTypeName: string | null;
    readonly dependencyKey: string | null;
    readonly isOptional: boolean;
    readonly isPrimitive: boolean;
};

export type SerialisedClassMetadata = {
    readonly className: string;
    readonly classKey: string;
    readonly filePath: string;
    readonly exportKind: ClassExportKind;
    readonly registryNamedExportIdentifier: string;
    readonly constructorParameters: readonly SerialisedParameterMetadata[];
    readonly methodParameters: ReadonlyArray<{
        readonly methodName: string;
        readonly parameters: readonly SerialisedParameterMetadata[];
    }>;
};

export type DependencyMapCacheFileEntry = {
    readonly fileRelativePath: string;
    readonly sha256Hash: string;
    readonly classMetadata: readonly SerialisedClassMetadata[];
};

export type DependencyMapCacheFile = {
    readonly schemaVersion: number;
    readonly basePath: string;
    readonly entries: readonly DependencyMapCacheFileEntry[];
};

/**
 * Schema version for the on-disk dependency map cache.
 *
 * This number is written into every cache file and checked on read. If the
 * number on disk does not match this constant, the cache is treated as
 * unusable and the dependency map is recompiled from source.
 *
 * Bump this version whenever the cache payload shape changes in a way that
 * older or newer builds cannot safely consume. Typical reasons to bump:
 *  - Adding, removing, or renaming fields on {@link DependencyMapCacheFile},
 *    {@link DependencyMapCacheFileEntry}, or {@link SerialisedClassMetadata}.
 *  - Changing the meaning or format of an existing field (e.g. switching
 *    `dependencyKey` from a raw type name to a canonical import-based key).
 *  - Changing how parameters or class metadata are serialised / deserialised.
 *
 * You do not need to bump the version for pure source-code changes in the
 * userland app — per-file SHA-256 hashes already handle that invalidation.
 *
 * Keep this value as a simple incrementing integer (1, 2, 3, ...). Never
 * reuse an older number.
 */
export const dependencyMapCacheSchemaVersion = 2;
