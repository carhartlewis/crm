// Eve embeds these source assets so the isolated sandbox needs no CRM workspace packages.
export { default as wireSource } from "./wire.ts?raw";

export { default as socketsSource } from "./sockets.ts?raw";

export { default as linkSource } from "./link.ts?raw";

export { default as streamSource } from "../browser-stream.ts?raw";

export { default as stepsSource } from "../browser-steps.ts?raw";
