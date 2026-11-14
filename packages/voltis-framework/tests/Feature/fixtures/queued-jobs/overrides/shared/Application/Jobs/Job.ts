// Composed over `minimal-app` as `shared/Application/Jobs/Job.ts`.
import { Job as FrameworkJob } from "@voltis/modules/Application/main";

// The app-level base for jobs, as a new app's shared tree declares it.
export abstract class Job<PayloadType = null> extends FrameworkJob<PayloadType>
{
}
