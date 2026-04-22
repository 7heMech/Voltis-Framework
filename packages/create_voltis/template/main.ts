import { createApplication } from '@bootstrap/App';

const app = createApplication(import.meta.dir);

try
{
    await app.boot();
    app.run();
}
catch
{
    // The framework has already printed a clear error banner via FatalBootErrorReporter.
    // Exit here so fatal boot/run errors are terminal for production processes.
    process.exit(1);
}

// TODO: implement app.shutdown() in the Application class for graceful shutdown
// process.on('SIGTERM', () => app.shutdown());
// process.on('SIGINT', () => app.shutdown());
