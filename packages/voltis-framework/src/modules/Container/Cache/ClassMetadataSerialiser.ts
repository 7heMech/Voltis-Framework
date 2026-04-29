import type {
    SerialisedClassMetadata,
    SerialisedParameterMetadata,
} from "@voltis/modules/Container/Cache/DependencyMapCacheEntry";
import type { ClassMetadata } from "@voltis/modules/Container/Types/ClassMetadata";
import type { ParameterMetadata } from "@voltis/modules/Container/Types/ParameterMetadata";

export class ClassMetadataSerialiser
{
    public serialise(classMetadata: ClassMetadata): SerialisedClassMetadata
    {
        return {
            className: classMetadata.className,
            classKey: classMetadata.classKey,
            filePath: classMetadata.filePath,
            exportKind: classMetadata.exportKind,
            registryNamedExportIdentifier: classMetadata.registryNamedExportIdentifier,
            constructorParameters: classMetadata.constructorParameters.map(
                (parameter) => this.serialiseParameter(parameter)
            ),
            methodParameters: [...classMetadata.methodParameters.entries()].map(
                ([methodName, parameters]) => ({
                    methodName: methodName,
                    parameters: parameters.map((parameter) => this.serialiseParameter(parameter)),
                })
            ),
        };
    }

    public deserialise(serialised: SerialisedClassMetadata): ClassMetadata
    {
        const methodParameters = new Map<string, readonly ParameterMetadata[]>();

        for (const methodEntry of serialised.methodParameters)
        {
            methodParameters.set(
                methodEntry.methodName,
                methodEntry.parameters.map((parameter) => this.deserialiseParameter(parameter))
            );
        }

        return {
            className: serialised.className,
            classKey: serialised.classKey,
            filePath: serialised.filePath,
            exportKind: serialised.exportKind,
            registryNamedExportIdentifier: serialised.registryNamedExportIdentifier,
            constructorParameters: serialised.constructorParameters.map(
                (parameter) => this.deserialiseParameter(parameter)
            ),
            methodParameters: methodParameters,
        };
    }

    private serialiseParameter(parameterMetadata: ParameterMetadata): SerialisedParameterMetadata
    {
        return {
            name: parameterMetadata.name,
            declaredTypeName: parameterMetadata.declaredTypeName,
            dependencyKey: parameterMetadata.dependencyKey,
            isOptional: parameterMetadata.isOptional,
            isPrimitive: parameterMetadata.isPrimitive,
        };
    }

    private deserialiseParameter(serialised: SerialisedParameterMetadata): ParameterMetadata
    {
        return {
            name: serialised.name,
            declaredTypeName: serialised.declaredTypeName,
            dependencyKey: serialised.dependencyKey,
            isOptional: serialised.isOptional,
            isPrimitive: serialised.isPrimitive,
        };
    }
}
