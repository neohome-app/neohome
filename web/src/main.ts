import "./lib/i18n";
import { mount } from "svelte";
import "./app.css";
import App from "./App.svelte";
import { registerPwa } from "./lib/pwa.svelte";
import { applyTheme } from "./lib/theme.svelte";

applyTheme();
registerPwa();

mount(App, { target: document.getElementById("app")! });
