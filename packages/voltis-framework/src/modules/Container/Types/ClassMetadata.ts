import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";

export type ClassMetadata = {
    readonly className: string;
    readonly classKey: string;
    readonly filePath: string;
    readonly constructorParameters: readonly ParameterMetadata[];
    readonly methodParameters: ReadonlyMap<string, readonly ParameterMetadata[]>;
};
