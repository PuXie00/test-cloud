import { isolateSelectPicker } from "./select-picker";
import { enableTwoFingerScroll } from "./two-finger-scroll";

/** A child owns only presentation. No scripts, second router or project provider are loaded. */
export function prepareDisplayView(view: Window, title: string) {
  const doc = view.document;
  doc.title = title;
  const base = doc.createElement("base");
  base.href = document.baseURI;
  doc.head.prepend(base);
  const styles = new Map<Element, Element>();
  const syncStyles = () => {
    const sources = Array.from(document.head.querySelectorAll('style, link[rel="stylesheet"]'));
    let previous: Element = base;
    for (const source of sources) {
      let clone = styles.get(source);
      if (!clone || !source.isEqualNode(clone)) {
        const next = doc.importNode(source, true);
        clone?.remove();
        clone = next;
        styles.set(source, clone);
      }
      if (previous.nextElementSibling !== clone) previous.after(clone);
      previous = clone;
    }
    for (const [source, clone] of styles) {
      if (!sources.includes(source)) {
        clone.remove();
        styles.delete(source);
      }
    }
  };
  const syncTheme = () => {
    for (const attr of ["class", "style", "lang", "dir", "data-theme"]) {
      const value = document.documentElement.getAttribute(attr);
      if (value === null) doc.documentElement.removeAttribute(attr);
      else doc.documentElement.setAttribute(attr, value);
    }
  };
  syncTheme();
  syncStyles();
  const restoreSelectPicker = isolateSelectPicker(view);
  const stopTwoFingerScroll = enableTwoFingerScroll(view);
  const themeObserver = new MutationObserver(syncTheme);
  themeObserver.observe(document.documentElement, { attributes: true });
  const styleObserver = new MutationObserver(syncStyles);
  styleObserver.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true });
  const root = doc.createElement("div");
  root.id = "root";
  root.dataset.displayWaiting = "请在左大屏登录并打开工程";
  doc.body.replaceChildren(root);
  return {
    view,
    root,
    dispose() {
      themeObserver.disconnect();
      styleObserver.disconnect();
      restoreSelectPicker();
      stopTwoFingerScroll();
      root.remove();
      base.remove();
      for (const clone of styles.values()) clone.remove();
    },
  };
}
