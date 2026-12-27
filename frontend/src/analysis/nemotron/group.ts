/**
 * From the detector's word boxes to the two axes the app needs. Pure geometry,
 * so the offline tests use exactly this code. The legend is in legend.ts.
 *
 * The detector says what each word is (tick label, legend label, title). What
 * is left is to find the row and the column that the tick labels form: which
 * axis a label belongs to is decided by where it is, not by its class, since
 * the detector names the axes of sideways bar charts by meaning, not position.
 */
import type { Rect } from "../shared/raster";

/** The network's classes, in its own order. */
export const CLASSES = [
    "chart_title",
    "x_title",
    "y_title",
    "xlabel",
    "ylabel",
    "other",
    "legend_label",
    "legend_title",
    "mark_label",
    "value_label",
] as const;
export type WordClass = (typeof CLASSES)[number];

/** One word or label found by the network, in image pixels. */
export interface Word extends Rect {
    kind: WordClass;
    score: number;
}

export interface GroupOptions {
    /** Least score for a word to count. */
    minScore: number;
    /** How far edges in one row or column may differ, in label heights. */
    rowTolerance: number;
    columnTolerance: number;
    /** Least length of a row or column, as a share of the image. */
    minSpan: number;
}

export const DEFAULT_GROUP: GroupOptions = {
    minScore: 0.3,
    rowTolerance: 0.6,
    columnTolerance: 0.8,
    minSpan: 0.15,
};

export interface AxisGroup {
    box: Rect;
    labels: Word[];
    title?: Word;
    score: number;
}
export interface Axes {
    horizontalAxis?: AxisGroup;
    verticalAxis?: AxisGroup;
}

const centerX = (r: Rect) => (r.x1 + r.x2) / 2;
const centerY = (r: Rect) => (r.y1 + r.y2) / 2;
const spread = (values: number[]) => Math.max(...values) - Math.min(...values);
export const middleOf = (values: number[]) =>
    [...values].sort((a, b) => a - b)[values.length >> 1];
export const mean = (values: number[]) =>
    values.reduce((sum, v) => sum + v, 0) / values.length;

export const unionOf = (rects: Rect[]): Rect => ({
    x1: Math.min(...rects.map((r) => r.x1)),
    y1: Math.min(...rects.map((r) => r.y1)),
    x2: Math.max(...rects.map((r) => r.x2)),
    y2: Math.max(...rects.map((r) => r.y2)),
});

/** Splits words into runs whose neighbouring values differ by at most `gap`. */
function clusters(words: Word[], value: (r: Rect) => number, gap: number) {
    const out: Word[][] = [];
    let last = -Infinity;
    for (const word of [...words].sort((a, b) => value(a) - value(b))) {
        const v = value(word);
        if (out.length && v - last <= gap) out[out.length - 1].push(word);
        else out.push([word]);
        last = v;
    }
    return out;
}

/** The lowest row of tick labels; labels in a row share their top edge, also when slanted. */
function findRow(ticks: Word[], size: number, width: number, o: GroupOptions) {
    const rows = clusters(ticks, (r) => r.y1, o.rowTolerance * size).filter(
        (row) => row.length > 1 && spread(row.map(centerX)) > o.minSpan * width
    );
    const solid = rows.filter((row) => row.length >= 3);
    // Clusters are sorted from top to bottom, so the last one is the lowest.
    return (solid.length ? solid : rows).at(-1);
}

/** The leftmost column of tick labels, sharing a right edge, a centre or a left edge. */
function findColumn(ticks: Word[], size: number, height: number, o: GroupOptions) {
    const edges = [(r: Rect) => r.x2, centerX, (r: Rect) => r.x1];
    const columns = edges
        .flatMap((edge) => clusters(ticks, edge, o.columnTolerance * size))
        .filter(
            (column) =>
                column.length > 1 &&
                spread(column.map(centerY)) > o.minSpan * height
        );
    const most = Math.max(0, ...columns.map((c) => c.length));
    let best: Word[] | undefined;
    let bestX = Infinity;
    for (const column of columns) {
        const x = Math.min(...column.map(centerX));
        if (column.length < 0.6 * most || x >= bestX) continue;
        best = column;
        bestX = x;
    }
    return best;
}

function axisGroup(labels: Word[], title: Word | undefined): AxisGroup {
    return {
        box: unionOf(labels),
        labels,
        title,
        score: mean(labels.map((w) => w.score)),
    };
}

export function findAxes(
    found: Word[],
    image: { width: number; height: number },
    options: Partial<GroupOptions> = {}
): Axes {
    const o = { ...DEFAULT_GROUP, ...options };
    const words = found.filter((w) => w.score >= o.minScore);
    const of = (...kinds: WordClass[]) =>
        words.filter((w) => kinds.includes(w.kind));
    const ticks = of("xlabel", "ylabel");
    if (!ticks.length) return {};

    const size = middleOf(ticks.map((t) => Math.min(t.x2 - t.x1, t.y2 - t.y1)));
    const row = findRow(ticks, size, image.width, o);
    const rest = ticks.filter((t) => !row?.includes(t));
    const column = findColumn(rest, size, image.height, o);
    const titles = of("x_title", "y_title");
    const nearest = (candidates: Word[], distance: (w: Word) => number) =>
        [...candidates].sort((a, b) => distance(a) - distance(b))[0];
    const axes: Axes = {};
    if (row) {
        const box = unionOf(row);
        const title = nearest(
            titles.filter((t) => t.y1 >= box.y1 && centerX(t) > box.x1),
            (t) => Math.abs(centerY(t) - centerY(box))
        );
        axes.horizontalAxis = axisGroup(row, title);
    }
    if (column) {
        const box = unionOf(column);
        const title = nearest(
            titles.filter((t) => centerX(t) < box.x2 && centerY(t) < box.y2),
            (t) => Math.abs(centerX(t) - centerX(box))
        );
        axes.verticalAxis = axisGroup(column, title);
    }
    return axes;
}
