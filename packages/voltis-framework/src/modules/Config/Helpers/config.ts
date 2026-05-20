import { getGlobalConfigRepository, tryGetGlobalConfigRepository } from "@voltis/modules/Config/GlobalConfigAccessor";
import type { ConfigSetOptions } from "@voltis/modules/Config/ConfigRepository";

type ConfigCallable = {
    <ValueType = unknown>(key: string): ValueType | undefined;
    <ValueType = unknown>(key: string, defaultValue: ValueType): ValueType;
};

type ConfigMethods = {
    readonly get: {
        <ValueType = unknown>(key: string): ValueType | undefined;
        <ValueType = unknown>(key: string, defaultValue: ValueType): ValueType;
    };
    readonly getOrFail: <ValueType = unknown>(key: string) => ValueType;
    readonly has: (key: string) => boolean;
    readonly set: (key: string, value: unknown, options?: ConfigSetOptions) => void;
    /**
     * Whether the Config module has finished bootstrapping and a
     * `ConfigRepository` has been installed on the global accessor.
     *
     * Non-throwing — returns `false` before boot instead of raising
     * the pre-boot error that `config(...)` and friends would. Useful
     * for framework primitives that legitimately need to *probe*
     * whether config is available (e.g. emit a loud-by-default
     * behaviour when called pre-boot) without paying for a try/catch
     * in the hot path.
     */
    readonly isBound: () => boolean;
};

export type ConfigHelper = ConfigCallable & ConfigMethods;

function configCallable<ValueType = unknown>(key: string, defaultValue?: ValueType): ValueType | undefined
{
    return getGlobalConfigRepository().get<ValueType>(key, defaultValue as ValueType);
}

const configHelper = configCallable as ConfigCallable & { -readonly [MethodKey in keyof ConfigMethods]: ConfigMethods[MethodKey] };

configHelper.get = function configGet<ValueType = unknown>(
    key: string,
    defaultValue?: ValueType
): ValueType | undefined
{
    return getGlobalConfigRepository().get<ValueType>(key, defaultValue as ValueType);
};

configHelper.getOrFail = function configGetOrFail<ValueType = unknown>(key: string): ValueType
{
    return getGlobalConfigRepository().getOrFail<ValueType>(key);
};

configHelper.has = function configHas(key: string): boolean
{
    return getGlobalConfigRepository().has(key);
};

configHelper.set = function configSet(
    key: string,
    value: unknown,
    options?: ConfigSetOptions
): void
{
    getGlobalConfigRepository().set(key, value, options);
};

configHelper.isBound = function configIsBound(): boolean
{
    return tryGetGlobalConfigRepository() !== null;
};

export const config: ConfigHelper = configHelper;
