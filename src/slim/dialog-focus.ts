const selector = 'button, a[href], area[href], input:not([type="hidden"]), select, textarea, summary, [tabindex], [contenteditable="true"]';

/** Recompute for each keypress: fieldsets and details can change while open. */
export function dialogTabStops(dialog: HTMLDialogElement): HTMLElement[] {
  const view = dialog.ownerDocument.defaultView;
  return Array.from(dialog.querySelectorAll<HTMLElement>(selector)).filter((element) => {
    if (element.tabIndex < 0 || element.matches(":disabled") ||
        element.closest('[hidden], [inert], [aria-hidden="true"]') ||
        element.getClientRects().length === 0) return false;
    const style = view?.getComputedStyle(element);
    if (style?.visibility === "hidden" || style?.visibility === "collapse") return false;
    for (let parent = element.parentElement; parent && parent !== dialog; parent = parent.parentElement) {
      if (parent.tagName !== "DETAILS" || parent.hasAttribute("open")) continue;
      const summary = Array.from(parent.children).find((child) => child.tagName === "SUMMARY");
      if (!summary?.contains(element)) return false;
    }
    return true;
  }).sort((left, right) => {
    const leftOrder = left.tabIndex > 0 ? left.tabIndex : Number.MAX_SAFE_INTEGER;
    const rightOrder = right.tabIndex > 0 ? right.tabIndex : Number.MAX_SAFE_INTEGER;
    return leftOrder - rightOrder;
  });
}

export function nextDialogFocus<T>(stops: readonly T[], active: T | null, backwards: boolean): T | undefined {
  if (!stops.length) return undefined;
  const index = active === null ? -1 : stops.indexOf(active);
  if (index < 0) return backwards ? stops.at(-1) : stops[0];
  return stops[(index + (backwards ? -1 : 1) + stops.length) % stops.length];
}
