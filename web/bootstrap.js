import { initializeLanguage } from "./i18n.js";

await initializeLanguage();
await import("./app.js");
