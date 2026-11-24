import { createApp } from 'vue';
import App from '@shared/resources/App.vue';
import { router } from '@shared/resources/router';
import '@shared/resources/app.css';

// The front end's entry: the file vite.config.ts lists, and the shell view
// loads by name. It starts the Vue application in the shell's <div id="app">.
createApp(App).use(router).mount('#app');
