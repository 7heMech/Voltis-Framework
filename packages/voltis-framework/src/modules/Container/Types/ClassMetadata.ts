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
    /**
     * The exported identifier to use in a static named import (`import { … }`).
     * Matches `className` for `export class Foo` and `export { Foo }`, but is the
     * public alias for `export { Foo as Bar }` (here `Bar`). Unused when
     * `exportKind` is `default` or `none` but always populated for simplicity.
     */
    readonly registryNamedExportIdentifier: string;
    readonly constructorParameters: readonly ParameterMetadata[];
    readonly methodParameters: ReadonlyMap<string, readonly ParameterMetadata[]>;
};
