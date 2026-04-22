import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";

export type DependencyMap = ReadonlyMap<string, ClassMetadata>;

export type MutableDependencyMap = Map<string, ClassMetadata>;
