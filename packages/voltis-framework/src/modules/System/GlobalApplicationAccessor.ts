import type { Application } from "@voltis/modules/System/Application";

let boundApplication: Application | null = null;

export function setGlobalApplication(application: Application): void
{
    boundApplication = application;
}

export function getGlobalApplication(): Application
{
    if (boundApplication === null)
    {
        throw new Error(
            "app() was called before an Application was constructed. " +
            "Instantiate `new App({ basePath })` first."
        );
    }

    return boundApplication;
}

export function resetGlobalApplication(): void
{
    boundApplication = null;
}
