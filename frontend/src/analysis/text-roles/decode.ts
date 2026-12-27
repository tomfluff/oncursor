import type { Rect } from "../shared/raster";
import { median, overlapArea, unionRect } from "./v9/labels";
import type { ChartFeatures } from "./features";

/** The roles, in the order of the model's output. */
export const ROLES = [
    ...["other", "xTick", "yTick", "topTick", "rightTick", "legendEntry"],
    ...["legendTitle", "colorBar", "xTitle", "yTitle", "chartTitle"],
] as const;
export type Role = (typeof ROLES)[number];

export const KINDS = ["horizontalAxis", "verticalAxis", "legend"] as const;
export type Kind = (typeof KINDS)[number];

/** Tuned on development charts; lengths are in text heights. */
export const D = {
    /** Least probability for a label to take a role. */
    accept: 0.5,
    /** Least probability that the chart has such a part at all. */
    present: 0.5,
    /** Labels further apart than this across the axis are another strip. */
    stripGap: 1,
    /** Legend entries further apart than this are another legend. */
    legendGap: [14, 5],
    padStrip: [0.25, 0.25],
    padLegend: [0.8, 0.35],
    padShare: 0.005,
};

export interface Part {
    box: Rect;
    /** Indices of the labels it is made of. */
    members: number[];
    confidence: number;
}

/** Sorts boxes into groups whose members are linked by small gaps. */
export function cluster(boxes: Rect[], gapX: number, gapY: number): number[][] {
    const group = boxes.map((_, i) => i);
    const root = (i: number): number =>
        group[i] === i ? i : (group[i] = root(group[i]));
    boxes.forEach((a, i) => {
        for (let j = 0; j < i; j++) {
            const b = boxes[j];
            const dx = Math.max(a.x1, b.x1) - Math.min(a.x2, b.x2);
            const dy = Math.max(a.y1, b.y1) - Math.min(a.y2, b.y2);
            if (dx <= gapX && dy <= gapY) group[root(i)] = root(j);
        }
    });
    const found = new Map<number, number[]>();
    boxes.forEach((_, i) => {
        const members = found.get(root(i));
        if (members) members.push(i);
        else found.set(root(i), [i]);
    });
    return [...found.values()];
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/** From role probabilities to the three parts; a missing part means "none". */
export function decodeRoles(
    chart: ChartFeatures,
    /** labels.length x ROLES.length, row by row. */
    roles: Float32Array,
    /** Probability that the chart has each of KINDS. */
    present: ArrayLike<number>,
    width: number,
    height: number
): Partial<Record<Kind, Part>> {
    const { labels, unit, swatches, special } = chart;
    const p = (label: number, role: Role) =>
        roles[label * ROLES.length + ROLES.indexOf(role)];

    /** A little air around the ink, never past the image. */
    const part = (
        rects: Rect[],
        [inX, inY]: number[],
        members: number[],
        weights: number[]
    ): Part => {
        const box = unionRect(rects);
        const x = Math.max(inX * unit, D.padShare * width);
        const y = Math.max(inY * unit, D.padShare * height);
        return {
            box: {
                x1: Math.max(0, box.x1 - x),
                y1: Math.max(0, box.y1 - y),
                x2: Math.min(width, box.x2 + x),
                y2: Math.min(height, box.y2 + y),
            },
            members,
            confidence: sum(weights) / weights.length,
        };
    };

    /** The heaviest group of labels with a role; the usual side goes first. */
    const strip = (sides: Role[], sideways: boolean): Part | undefined => {
        for (const role of sides) {
            const chosen = labels.flatMap((_, i) =>
                p(i, role) > D.accept ? [i] : []
            );
            if (!chosen.length) continue;
            const gap = D.stripGap * unit;
            const groups = cluster(
                chosen.map((i) => labels[i]),
                sideways ? gap : Infinity,
                sideways ? Infinity : gap
            ).map((group) => group.map((k) => chosen[k]));
            const weights = (group: number[]) => group.map((i) => p(i, role));
            const best = groups.reduce((a, b) =>
                sum(weights(b)) > sum(weights(a)) ? b : a
            );
            // One label alone does not make an axis.
            if (best.length < 2) continue;
            return part(
                best.map((i) => labels[i]),
                D.padStrip,
                best,
                weights(best)
            );
        }
        return undefined;
    };

    const legend = (): Part | undefined => {
        const weight = (i: number) =>
            p(i, "legendEntry") + p(i, "legendTitle") + p(i, "colorBar");
        const chosen = labels.flatMap((_, i) =>
            weight(i) > D.accept ? [i] : []
        );
        if (!chosen.length) return undefined;
        const sample = (i: number) =>
            swatches.left.get(labels[i]) ?? swatches.right.get(labels[i]);
        const onLeft = chosen.filter((i) => {
            const found = sample(i);
            return found && found.box.x1 < labels[i].x1;
        });
        const offset = median(
            onLeft.map((i) => labels[i].x1 - (sample(i)?.box.x1 ?? 0))
        );
        const full = chosen.map((i): Rect => {
            const found = sample(i);
            const box = found ? unionRect([labels[i], found.box]) : labels[i];
            const { x1, y1, x2, y2 } = box;
            // A sample that was not seen stands where its neighbours' do.
            const guess =
                !onLeft.includes(i) &&
                p(i, "legendEntry") > 0.5 &&
                onLeft.some(
                    (k) => Math.abs(labels[k].x1 - labels[i].x1) < 0.6 * unit
                );
            return {
                x1: guess ? Math.min(x1, labels[i].x1 - offset) : x1,
                y1,
                x2,
                y2,
            };
        });
        const [gapX, gapY] = D.legendGap;
        const best = cluster(full, gapX * unit, gapY * unit).reduce((a, b) =>
            sum(b.map((k) => weight(chosen[k]))) >
            sum(a.map((k) => weight(chosen[k])))
                ? b
                : a
        );
        const rects = best.map((k) => full[k]);
        const members = best.map((k) => chosen[k]);
        // The colour bar itself is no text, so its box comes from the pixels.
        if (
            special &&
            (members.some((i) => p(i, "colorBar") > 0.3) ||
                rects.some(
                    (r) =>
                        overlapArea(special.box, r) >
                        0.5 * (r.x2 - r.x1) * (r.y2 - r.y1)
                ))
        )
            rects.push(special.box);
        return part(rects, D.padLegend, members, members.map(weight));
    };

    const found: Partial<Record<Kind, Part>> = {
        horizontalAxis: strip(["xTick", "topTick"], false),
        verticalAxis: strip(["yTick", "rightTick"], true),
        legend: legend(),
    };
    KINDS.forEach((kind, k) => {
        if (present[k] < D.present) delete found[kind];
    });
    return found;
}
