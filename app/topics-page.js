import { mountTopics } from "./topics.js";

let dispose = mountTopics();
window.addEventListener("pagehide", () => dispose());
window.addEventListener("pageshow", (event) => {
  if (event.persisted) dispose = mountTopics();
});
