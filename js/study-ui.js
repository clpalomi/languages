export const $ = (selector) => document.querySelector(selector);
export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(label, handler, className = "") {
  const node = element("button", label, className);
  node.type = "button";
  node.addEventListener("click", handler);
  return node;
}

let timer;
export function notify(message, error = false) {
  const feedback = $("dialog[open] .feedback") || $("#notice");
  feedback.textContent = message;
  feedback.classList.toggle("error", error);
  if (error) feedback.scrollIntoView({ block: "nearest" });
  if (feedback === $("#notice")) {
    clearTimeout(timer);
    feedback.hidden = !message;
    if (message) timer = setTimeout(() => { feedback.hidden = true; }, error ? 9000 : 4000);
  }
}

// Keep the active lesson and modal stable for the lifetime of a write.
let busy = false;
export async function run(message, task) {
  if (busy) return;
  busy = true;
  const active = document.activeElement;
  const dialog = $("dialog[open]");
  const controls = [$("#workspace"), $("#language-picker"), $("#tokens"), ...document.querySelectorAll("dialog[open] form, dialog[open] button")];
  for (const control of controls) control.inert = true;
  notify(message);
  try {
    await task();
    if (message && ($("dialog[open] .feedback") || $("#notice")).textContent === message) notify("");
  } catch (error) {
    notify(error.message || "Please try again.", true);
  } finally {
    busy = false;
    for (const control of controls) control.inert = false;
    if (document.activeElement === document.body && dialog === $("dialog[open]")) active?.focus({ preventScroll: true });
  }
}

export function openDialog(id) {
  const dialog = $(id);
  $("#notice").hidden = true;
  const feedback = dialog.querySelector(".feedback");
  if (feedback) feedback.textContent = "";
  dialog.showModal();
}

for (const dialog of document.querySelectorAll("dialog")) {
  dialog.querySelector(".close").onclick = () => { if (!busy) dialog.close(); };
  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
}
