/** 双栏在窄屏共用一个位置。只切换可见性，保留两栏的内容、焦点上下文和滚动位置。 */
export function bindViews(group) {
  const buttons = [...group.querySelectorAll("button[aria-controls]")];
  const panels = buttons.map((button) => document.getElementById(button.getAttribute("aria-controls")));

  function show(id) {
    const selected = panels.findIndex((panel) => panel.id === id);
    if (selected < 0) return;
    const leaving = panels.some((panel, i) => i !== selected && panel.contains(document.activeElement));
    panels.forEach((panel, i) => {
      buttons[i].setAttribute("aria-pressed", String(i === selected));
      panel.classList.toggle("view-inactive", i !== selected);
    });
    if (leaving && window.matchMedia?.("(max-width: 820px)").matches) {
      buttons[selected].focus({ preventScroll: true });
    }
  }

  buttons.forEach((button, i) => {
    button.addEventListener("click", () => show(panels[i].id));
    button.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: buttons.length - 1 }[event.key];
      if (next == null) return;
      event.preventDefault();
      const target = buttons[(next + buttons.length) % buttons.length];
      target.focus();
      target.click();
    });
  });
  show(panels[0].id);
  return show;
}
