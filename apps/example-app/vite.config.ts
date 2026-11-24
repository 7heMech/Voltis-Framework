import vue from '@vitejs/plugin-vue';
import { defineConfig } from 'vite';
import { voltis } from 'voltis/vite';

// The application's front end, built by Vite. The voltis() plugin fits it to
// the server: `bun voltis build` writes it to public/build, and `bun run dev`
// runs Vite's development server beside the application.
//
// `entries` lists the files a view loads by name, with this.assets().
export default defineConfig({
    plugins: [
        voltis({
            entries: [
                // The Vue application: the calendar's pages and the not-found page.
                'shared/resources/main.ts',
                // The script of the streaming demo, a server-rendered view.
                'modules/Streaming/resources/streaming-demo.ts',
            ],
        }),
        vue(),
    ],

    // The example app is developed inside a container, whose published port
    // cannot reach a server listening on the container's own loopback
    // address, so Vite's development server listens on every address. That
    // also opens it to the local network, which is why the template a new
    // application starts from leaves this line commented out.
    server: { host: true },
});
