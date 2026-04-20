export type ParameterMetadata = {
    readonly name: string;
    readonly declaredTypeName: string | null;
    readonly dependencyKey: string | null;
    readonly isOptional: boolean;
    readonly isPrimitive: boolean;
};
