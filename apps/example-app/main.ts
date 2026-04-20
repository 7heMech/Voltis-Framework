import { createApplication } from '@bootstrap/App';

const app = createApplication(import.meta.dir);

await app.boot();
app.run();

// TODO: implement app.shutdown() in the Application class for graceful shutdown
// process.on('SIGTERM', () => app.shutdown());
// process.on('SIGINT', () => app.shutdown());
