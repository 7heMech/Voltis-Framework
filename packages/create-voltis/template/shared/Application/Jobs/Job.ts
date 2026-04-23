// TODO: extend Job base class from voltis/queue once the queue system exists.
// Shared jobs live in shared/Application/Jobs/ when they coordinate work across modules.
export abstract class Job
{
    // TODO: add shared queued job conventions once the framework queue module exists:
    // queue name, delay, retries, timeout, and a run() or execute() contract.
}
