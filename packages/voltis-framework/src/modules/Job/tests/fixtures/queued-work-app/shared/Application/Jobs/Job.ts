import { Job as FrameworkJob } from "#voltis/modules/Application/Job";

// The app-level base for jobs, as a new app's shared tree declares it:
// concrete jobs extend this, never the framework's Job directly.
export abstract class Job<PayloadType = null> extends FrameworkJob<PayloadType>
{
}
