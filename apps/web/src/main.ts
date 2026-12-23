import "@fontsource-variable/geist/index.css";
import "@fontsource-variable/geist-mono/index.css";
import "./style.css";

import { createApp } from "vue";

import App from "./App.vue";
import { i18n } from "./i18n/index.js";
import { router } from "./router.js";

createApp(App).use(i18n).use(router).mount("#app");
