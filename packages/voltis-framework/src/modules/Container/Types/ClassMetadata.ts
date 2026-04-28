import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";

/**
 * How a class declaration is exported from its source module. Drives the
 * generated class registry: named exports use `import { Name as alias }`,
 * default exports use `import alias from` (default binding is not a named export).
 */
export const ClassExportKind = {
    NONE: "none",
    NAMED: "named",
    DEFAULT: "default",
} as const;

export type ClassExportKind = (typeof ClassExportKind)[keyof typeof ClassExportKind];

export type ClassMetadata = {
    readonly className: string;
    readonly classKey: string;
    readonly filePath: string;
    readonly exportKind: ClassExportKind;
    readonly constructorParameters: readonly ParameterMetadata[];
    readonly methodParameters: ReadonlyMap<string, readonly ParameterMetadata[]>;
};
