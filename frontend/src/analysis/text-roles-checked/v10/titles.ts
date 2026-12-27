import type { Rect } from "../../shared/raster";
import { unionRect, type Label } from "./labels";
import { P } from "./params";

/**
 * An axis title is the text nearest to the tick labels on the side away from
 * the plot, and centred on them (the rule used by ReVision and FigureSeer).
 */
export function findTitle(
    axis: "x" | "y",
    strip: Rect,
    /** The other axis's strip; tells on which side the plot is. */
    other: Rect | undefined,
    labels: Label[],
    unit: number
): Label[] {
    const T = P.title;
    // The same rule for both axes, written along (a) and across (c) the strip.
    const span = (r: Rect) =>
        axis === "x"
            ? { a1: r.x1, a2: r.x2, c1: r.y1, c2: r.y2 }
            : { a1: r.y1, a2: r.y2, c1: r.x1, c2: r.x2 };
    const s = span(strip);
    const middle = (s.c1 + s.c2) / 2;
    let away = axis === "x" ? 1 : -1;
    if (other) {
        // The other strip runs along the plot, so its middle is the plot's.
        const plot =
            axis === "x"
                ? (other.y1 + other.y2) / 2
                : (other.x1 + other.x2) / 2;
        away = middle > plot ? 1 : -1;
    }
    const length = s.a2 - s.a1;
    const center = (s.a1 + s.a2) / 2;
    const candidates = labels.flatMap((label) => {
        if (label.marker) return [];
        if (label.kind !== (axis === "x" ? "level" : "upright")) return [];
        const l = span(label);
        const gap = away > 0 ? l.c1 - s.c2 : s.c1 - l.c2;
        const off = Math.abs((l.a1 + l.a2) / 2 - center);
        if (gap < -0.5 * unit || gap > T.reach * unit) return [];
        if (off > T.offCenter * length || l.a2 - l.a1 > 1.3 * length) return [];
        return [{ label, gap }];
    });
    if (!candidates.length) return [];
    const nearest = Math.min(...candidates.map((c) => c.gap));
    const lines = candidates
        .filter((c) => c.gap < nearest + T.wrap * unit)
        .map((c) => c.label);
    // Reading order: top to bottom, or left to right for upright lines.
    return lines.sort((p, q) => (axis === "x" ? p.y1 - q.y1 : p.x1 - q.x1));
}

export const titleBox = (lines: Label[]): Rect | undefined =>
    lines.length ? unionRect(lines) : undefined;
