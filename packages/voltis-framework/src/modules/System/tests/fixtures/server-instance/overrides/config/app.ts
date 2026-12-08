// Composed over `app` as `config/app.ts`.

/**
 * Literal values, with no env() reads, keep the boot hermetic: an APP_NAME
 * or APP_PORT set in the shell that runs the tests never changes what boots.
 * Port 0 asks the OS for a free port, so test files running at the same
 * time never collide. ServerInstanceLifecycle reads the name and the
 * environment back from the status snapshot.
 */
export const appConfig = {
    name: "ServerInstanceFixtureApp",
    url: "http://127.0.0.1",
    hostname: "127.0.0.1",
    port: 0,
    environment: "test",
    key: "base64:JH/wAIkOeWJU69NBrV3wz3O+vVrsvttkjGK5XtMVrLw=",
    previousKeys: "",
};
