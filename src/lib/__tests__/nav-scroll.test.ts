import { describe, expect, it } from "vitest";
import { getHorizontalScrollEdges } from "@/lib/nav-scroll";

describe("mobile navigation scroll affordance", () => {
  it("shows no fades when the strip fits", () => {
    expect(getHorizontalScrollEdges(0, 320, 375)).toEqual({
      canScrollLeft: false,
      canScrollRight: false,
    });
  });

  it("shows the forward fade at the start and both fades in the middle", () => {
    expect(getHorizontalScrollEdges(0, 900, 375)).toEqual({
      canScrollLeft: false,
      canScrollRight: true,
    });
    expect(getHorizontalScrollEdges(200, 900, 375)).toEqual({
      canScrollLeft: true,
      canScrollRight: true,
    });
  });

  it("shows only the backward fade at the end and tolerates subpixel boundaries", () => {
    expect(getHorizontalScrollEdges(525, 900, 375)).toEqual({
      canScrollLeft: true,
      canScrollRight: false,
    });
    expect(getHorizontalScrollEdges(0.5, 900, 375)).toEqual({
      canScrollLeft: false,
      canScrollRight: true,
    });
    expect(getHorizontalScrollEdges(524.5, 900, 375)).toEqual({
      canScrollLeft: true,
      canScrollRight: false,
    });
  });
});
