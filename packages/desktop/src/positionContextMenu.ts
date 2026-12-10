/** Keep a fixed-position menu and its animation origin at the pointer, including at viewport edges. */
export function positionContextMenu(element: HTMLElement, { x, y }: { x: number; y: number }) {
  const margin = 8;
  const width = element.offsetWidth || element.getBoundingClientRect().width;
  const height = element.offsetHeight || element.getBoundingClientRect().height;
  const left = Math.max(
    margin,
    Math.min(x + width <= window.innerWidth - margin ? x : x - width, window.innerWidth - width - margin),
  );
  const top = Math.max(
    margin,
    Math.min(y + height <= window.innerHeight - margin ? y : y - height, window.innerHeight - height - margin),
  );
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;
  const originX = Math.max(0, Math.min(width, x - left));
  const originY = Math.max(0, Math.min(height, y - top));
  element.style.setProperty("--popover-origin", `${originX}px ${originY}px`);
}
