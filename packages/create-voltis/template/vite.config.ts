import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { voltis } from 'voltis/vite';

// The application's front end, built by Vite. The voltis() plugin fits it to
// the server: `bun voltis build` writes it to public/build, and `bun run dev`
// runs Vite's development server beside the application.
//
// `entries` lists the files a view loads by name, with this.assets(). An
// application with no front end deletes this file, tsconfig.resources.json,
// the resources/ folders and the shell view with its routes.
export default defineConfig({
    plugins: [
        voltis({ entries: ['shared/resources/main.ts'] }),
        vue(),
    ],

    // To run `bun run dev` inside a container, uncomment the line below.
    // Vite's development server listens on the machine's own loopback
    // address unless told otherwise, and a container's published port
    // cannot reach that. `host: true` makes it listen on every address,
    // which also opens the development server to the local network, so it
    // is off until it is needed.
    // server: { host: true },
});
