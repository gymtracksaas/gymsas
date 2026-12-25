export function captureViewPosition(): () => void {
  const focused = document.activeElement;
  const scrolled = [
    document.scrollingElement,
    ...document.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
  ].flatMap((element) => element ? [{ element, left: element.scrollLeft, top: element.scrollTop }] : []);
  return () => {
    for (const { element, left, top } of scrolled) element.scrollTo({ left, top, behavior: "instant" });
    if (focused instanceof HTMLElement && focused !== document.body && focused.isConnected) {
      focused.focus({ preventScroll: true });
    }
  };
}
