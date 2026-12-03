import { createApp } from 'vue';
import App from '@shared/resources/App.vue';
import { auth } from '@shared/resources/auth';
import { client } from '@shared/resources/client';
import { router } from '@shared/resources/router';
import '@shared/resources/app.css';

// Before any page opens, the router asks who is signed in, and sends a
// visitor away from a page that needs a signed-in user.
auth.protect(router, client);

// The front end's entry: the file vite.config.ts lists, and the shell view
// loads by name. It starts the Vue application in the shell's <div id="app">.
createApp(App).use(router).mount('#app');
