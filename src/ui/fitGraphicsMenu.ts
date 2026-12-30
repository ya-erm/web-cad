/** React ref for dropdowns clipped by the graphics area above the document tabs. */
export function fitGraphicsMenu(menu: HTMLDivElement | null) {
  const graphics = menu?.closest('.graphics');
  if (!menu || !graphics) return;
  const fit = () => {
    const room = graphics.getBoundingClientRect().bottom - menu.getBoundingClientRect().top;
    menu.style.maxHeight = Math.max(0, Math.floor(room) - 6) + 'px';
  };
  fit();
  const observer = new ResizeObserver(fit);
  observer.observe(graphics);
  return () => observer.disconnect();
}
