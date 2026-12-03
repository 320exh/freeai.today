export interface HorizontalScrollEdges {
  canScrollLeft: boolean;
  canScrollRight: boolean;
}

/** Report which directions still have meaningful horizontal content to reveal. */
export function getHorizontalScrollEdges(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
  tolerance = 1,
): HorizontalScrollEdges {
  const maxScrollLeft = Math.max(0, scrollWidth - clientWidth);
  const currentScrollLeft = Math.min(maxScrollLeft, Math.max(0, scrollLeft));

  return {
    canScrollLeft: currentScrollLeft > tolerance,
    canScrollRight: maxScrollLeft - currentScrollLeft > tolerance,
  };
}
