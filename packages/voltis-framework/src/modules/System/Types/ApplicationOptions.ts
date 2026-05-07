import type { ApplicationKernels } from "@voltis/modules/System/Types/ApplicationKernels";

export type ApplicationOptions = {
    readonly basePath: string;
    readonly kernels?: ApplicationKernels;
};
