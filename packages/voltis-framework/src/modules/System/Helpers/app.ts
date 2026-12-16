import type { Application } from "#voltis/modules/System/Application";
import { getGlobalApplication } from "#voltis/modules/System/GlobalApplicationAccessor";

export function app(): Application
{
    return getGlobalApplication();
}
