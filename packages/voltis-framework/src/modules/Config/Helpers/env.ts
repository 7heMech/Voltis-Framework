import { EnvAccessError } from "#voltis/modules/Config/EnvAccessError";
import {
    getGlobalValidatedEnv,
    isCurrentlyLoadingConfigFiles,
} from "#voltis/modules/Config/GlobalConfigAccessor";

export function env<ValueType = unknown>(variableName: string): ValueType | undefined;
export function env<ValueType = unknown>(variableName: string, defaultValue: ValueType): ValueType;
export function env<ValueType = unknown>(variableName: string, defaultValue?: ValueType): ValueType | undefined
{
    if (!isCurrentlyLoadingConfigFiles())
    {
        throw new EnvAccessError(variableName);
    }

    const validatedEnv = getGlobalValidatedEnv();

    if (Object.prototype.hasOwnProperty.call(validatedEnv, variableName))
    {
        const resolvedValue = validatedEnv[variableName];

        if (resolvedValue !== undefined)
        {
            return resolvedValue as ValueType;
        }
    }

    return defaultValue;
}
