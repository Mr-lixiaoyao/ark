/**
 * macOS 27 微移时，系统会在 WebKit 更新自定义光标前短暂画回普通箭头。
 * 只在分隔线上由页面绘制指针，拖动时由 body 接管方向，避免经过编辑器时切回文本光标。
 */
export function installResizeCursor(): () => void {
  const cursor = document.createElement("div");
  cursor.className = "resize-cursor";
  cursor.setAttribute("aria-hidden", "true");
  document.body.append(cursor);

  const hide = () => {
    delete document.body.dataset.resizePointer;
  };
  const update = (event: MouseEvent) => {
    const { dataset } = document.body;
    const axis = dataset.resize ?? (event.target instanceof HTMLElement ? event.target.getAttribute("data-resize") : null);
    if (axis !== "x" && axis !== "y") {
      if (dataset.resizePointer) hide();
      return;
    }
    if (dataset.resizePointer !== axis) dataset.resizePointer = axis;
    cursor.style.transform = `translate3d(${event.clientX}px, ${event.clientY}px, 0)`;
  };
  const onOut = (event: MouseEvent) => {
    if (!event.relatedTarget) hide();
  };

  // 布局变化（松手后撤掉遮罩、收起侧栏）也会触发 mouseover，此时鼠标可能完全没动。
  document.addEventListener("mouseover", update, true);
  document.addEventListener("mousemove", update, true);
  document.addEventListener("mouseout", onOut, true);
  window.addEventListener("blur", hide);
  return () => {
    document.removeEventListener("mouseover", update, true);
    document.removeEventListener("mousemove", update, true);
    document.removeEventListener("mouseout", onOut, true);
    window.removeEventListener("blur", hide);
    hide();
    cursor.remove();
  };
}
