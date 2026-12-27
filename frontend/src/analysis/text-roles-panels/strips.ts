import type { Rect } from "../shared/raster";
import type { ChartFeatures } from "../text-roles/features";
import { cluster, D, ROLES, type Role } from "../text-roles/decode";
import { median, unionRect } from "../text-roles/v9/labels";

/** Tuned on development figures with several panels. */
const S = {
    /** Least probability of being a tick label, on either side of the plot. */
    accept: 0.35,
    /** A strip ends where the step to the next label exceeds this many usual ones. */
    split: 3.5,
};

/** One column or row of tick labels. A figure can have several per direction. */
export interface Strip {
    /** What to show: the labels with a little air around them. */
    box: Rect;
    /** What to choose by: the labels themselves, without overlapping corners. */
    reach: Rect;
    /** Indices of the labels it is made of. */
    members: number[];
}

/** The model's roles to every strip of tick labels, not only the main one. */
export function findStrips(
    { labels, unit }: ChartFeatures,
    /** labels.length x ROLES.length, row by row. */
    roles: Float32Array,
    width: number,
    height: number
): { horizontalAxis: Strip[]; verticalAxis: Strip[] } {
    const p = (label: number, role: Role) =>
        roles[label * ROLES.length + ROLES.indexOf(role)];
    const airX = Math.max(D.padStrip[0] * unit, D.padShare * width);
    const airY = Math.max(D.padStrip[1] * unit, D.padShare * height);

    const strips = (sides: [Role, Role], sideways: boolean): Strip[] => {
        const chosen = labels.flatMap((_, i) =>
            p(i, sides[0]) + p(i, sides[1]) > S.accept ? [i] : []
        );
        const gap = D.stripGap * unit;
        const lines = cluster(
            chosen.map((i) => labels[i]),
            sideways ? gap : Infinity,
            sideways ? Infinity : gap
        );
        const middle = (i: number) =>
            sideways
                ? (labels[i].y1 + labels[i].y2) / 2
                : (labels[i].x1 + labels[i].x2) / 2;
        const parts = lines.flatMap((line) => {
            const sorted = line
                .map((k) => chosen[k])
                .sort((a, b) => middle(a) - middle(b));
            const steps = sorted
                .slice(1)
                .map((i, k) => middle(i) - middle(sorted[k]));
            const usual = median(steps.filter((step) => step > 1e-6));
            const cut: number[][] = [[sorted[0]]];
            steps.forEach((step, k) => {
                const apart = steps.length > 1 && usual > 0;
                if (apart && step > S.split * usual) cut.push([]);
                cut[cut.length - 1].push(sorted[k + 1]);
            });
            return cut;
        });
        // One label alone does not make an axis.
        return parts
            .filter((members) => members.length > 1)
            .map((members) => {
                const reach = unionRect(members.map((i) => labels[i]));
                const box = {
                    x1: Math.max(0, reach.x1 - airX),
                    y1: Math.max(0, reach.y1 - airY),
                    x2: Math.min(width, reach.x2 + airX),
                    y2: Math.min(height, reach.y2 + airY),
                };
                return { box, reach: { ...reach }, members };
            });
    };

    const verticalAxis = strips(["yTick", "rightTick"], true);
    const horizontalAxis = strips(["xTick", "topTick"], false);
    for (const v of verticalAxis)
        for (const h of horizontalAxis) trimCorner(v.reach, h.reach);
    return { horizontalAxis, verticalAxis };
}

/**
 * Strips that overlap at a corner lose it, by the smaller cut. A strip is cut
 * only where its end lies inside the other one: in a grid of plots, rows and
 * columns cross in the middle, and there both stay whole.
 */
function trimCorner(v: Rect, h: Rect) {
    if (Math.min(v.x2, h.x2) <= Math.max(v.x1, h.x1)) return;
    if (Math.min(v.y2, h.y2) <= Math.max(v.y1, h.y1)) return;
    const below = v.y2 - h.y1;
    const above = h.y2 - v.y1;
    const left = v.x2 - h.x1;
    const right = h.x2 - v.x1;
    const cutV = Math.min(below, above);
    const cutH = Math.min(left, right);
    const costV = cutV <= h.y2 - h.y1 ? cutV / (v.y2 - v.y1) : Infinity;
    const costH = cutH <= v.x2 - v.x1 ? cutH / (h.x2 - h.x1) : Infinity;
    if (costV === Infinity && costH === Infinity) return;
    if (costV <= costH) {
        if (below <= above) v.y2 = h.y1;
        else v.y1 = h.y2;
    } else if (left <= right) h.x1 = v.x2;
    else h.x2 = v.x1;
}
