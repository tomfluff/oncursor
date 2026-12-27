import type { Raster, Rect } from "../../shared/raster";
import { contact, facesBars, type Edges } from "./evidence";
import { colorDistance, median, unionRect, type Label, type RGB } from "./labels";
import { P } from "./params";

/** A run of aligned labels that may be the tick labels of one axis. */
export interface Strip {
    members: Label[];
    box: Rect;
    score: number;
    /** On the usual side of the plot: below it, or left of it. */
    usual: boolean;
    /** The parts of the score, for the debug notes. */
    parts: Record<string, number>;
}

export interface AxesResult {
    row?: Strip;
    column?: Strip;
    score: number;
    /** Every candidate that was scored; see features.ts. */
    rows: Strip[];
    columns: Strip[];
}

export interface AxesInput {
    image: Raster;
    edges: Edges;
    labels: Label[];
    unit: number;
    /** Colours of the page: tick labels stand on one of them. */
    page: RGB[];
    /** Labels with a colour sample beside them: legend entries, not ticks. */
    withSwatch: Set<Label>;
    /** Most labels stand around a circle. */
    polar: boolean;
}

/** 1 for perfectly even gaps between the labels, towards 0 for scattered. */
function regularity(positions: number[]): number {
    const sorted = [...positions].sort((a, b) => a - b);
    const gaps = sorted
        .slice(1)
        .map((v, i) => v - sorted[i])
        .filter((g) => g > 1);
    if (!gaps.length) return 0;
    if (gaps.length === 1) return 0.5;
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const sd = Math.sqrt(
        gaps.reduce((a, g) => a + (g - mean) ** 2, 0) / gaps.length
    );
    return 1 / (1 + sd / mean);
}

/** Every maximal set of labels that agree on one of the given coordinates. */
export function alignedGroups(
    labels: Label[],
    keys: ((label: Label) => number | undefined)[],
    tolerance: number
): Label[][] {
    const groups = new Map<string, Label[]>();
    for (const key of keys) {
        const keyed = labels.flatMap((label) => {
            const value = key(label);
            return value === undefined ? [] : [{ label, value }];
        });
        for (const { value } of keyed) {
            const members = keyed
                .filter((k) => Math.abs(k.value - value) <= tolerance)
                .map((k) => k.label);
            if (members.length < 2) continue;
            groups.set(members.map((m) => m.index).join(), members);
        }
    }
    return [...groups.values()];
}

const share = <T>(items: T[], test: (item: T) => boolean) =>
    items.filter(test).length / (items.length || 1);

/** Share of the labels that do not look like the typical one of the group. */
function mixed(members: Label[]): number {
    const line = median(members.map((m) => m.line));
    const typical = members.reduce((best, m) => {
        const like = (a: Label) =>
            members.filter((b) => colorDistance(a.ink, b.ink) < 70).length;
        return like(m) > like(best) ? m : best;
    });
    return share(
        members,
        (m) =>
            Math.abs(m.line - line) > 0.3 * line ||
            colorDistance(m.ink, typical.ink) > 70
    );
}

/**
 * Finds the tick-label row and column together. The features come from Poco &
 * Heer 2017 (alignment, and the span of the aligned set) and FigureSeer (the
 * largest aligned set, the outermost on a tie). Two kinds of evidence beyond
 * the text are added: a line, frame or panel edge along the strip, and signs
 * that the labels are something else (a swatch beside them, a coloured cell
 * behind them). Scoring the pair jointly lets the L shape of a real chart
 * settle what one strip alone cannot.
 */
export function findAxes(input: AxesInput): AxesResult {
    const { image, edges, labels, unit, page, withSwatch, polar } = input;
    const { width, height } = image;
    const S = P.strip;
    const tolerance = S.align * unit;

    const common = (members: Label[], positions: number[], span: number) => ({
        count: Math.min(members.length, S.countCap) / S.countCap,
        span: S.wSpan * span,
        regular: S.wRegular * regularity(positions),
        // Slanted text is set for tick labels only, so two of those will do.
        few:
            members.length < 3 && members.some((m) => m.kind !== "slanted")
                ? -S.wFew
                : 0,
        swatch: -S.wSwatch * share(members, (m) => withSwatch.has(m)),
        cell:
            -S.wCell *
            share(members, (m) =>
                page.every((c) => colorDistance(m.background, c) > 24)
            ),
        mixed: -S.wMixed * mixed(members),
    });
    const strip = (
        members: Label[],
        parts: Record<string, number>,
        usual: boolean
    ): Strip => ({
        members,
        box: unionRect(members),
        parts,
        usual,
        score: Object.values(parts).reduce((a, b) => a + b, 0),
    });
    // An axis may also stand at the top or on the right. The same cues hold in
    // mirror image, at a small discount: with two axes, the usual one is meant.
    const eitherSide = (make: (usual: boolean) => Strip): Strip => {
        const [a, b] = [make(true), make(false)];
        return b.score > a.score ? b : a;
    };
    const strongest = (
        from: number,
        to: number,
        read: (v: number) => number
    ) => {
        let most = 0;
        for (let v = from; v < to; v++) most = Math.max(most, read(v));
        return most;
    };

    const rows = alignedGroups(
        labels,
        [
            (l) => (l.kind === "level" ? l.cy : undefined),
            (l) => (l.kind !== "slanted" ? l.y1 : undefined),
            (l) => l.hang?.y,
        ],
        tolerance
    ).map((members) => {
        const box = unionRect(members);
        const xs = members.map((m) => m.hang?.x ?? m.cx);
        const shared = common(
            members,
            xs,
            (Math.max(...xs) - Math.min(...xs)) / width
        );
        const reach = S.lineReach * unit;
        return eitherSide((usual) => {
            const beyond = labels.filter(
                (l) =>
                    (usual ? l.cy > box.y2 : l.cy < box.y1) &&
                    l.cx > box.x1 &&
                    l.cx < box.x2
            ).length;
            const from = usual ? box.y1 - reach : box.y2;
            const line = strongest(from, from + reach, (y) =>
                edges.horizontal(y, box.x1, box.x2, 1.5 * unit)
            );
            const toward = usual ? "up" : "down";
            const far = S.contactReach * unit;
            return strip(
                members,
                {
                    ...shared,
                    contact:
                        S.wContact * contact(image, members, toward, unit, far),
                    edge:
                        S.wEdge *
                        (usual ? box.y1 / height : 1 - box.y2 / height),
                    outside: -S.wOutside * Math.max(0, beyond - 1),
                    line: S.wLine * line,
                    polar: polar && line < 0.5 ? -S.wPolar : 0,
                    unusual: usual ? 0 : -S.wUnusual * (line < 0.5 ? 2 : 1),
                },
                usual
            );
        });
    });
    const columns = alignedGroups(
        labels.filter((l) => l.kind !== "slanted"),
        [(l) => l.x2, (l) => l.x1, (l) => l.cx],
        tolerance
    ).map((members) => {
        const box = unionRect(members);
        const ys = members.map((m) => m.cy);
        const shared = common(
            members,
            ys,
            (Math.max(...ys) - Math.min(...ys)) / height
        );
        const reach = S.lineReach * unit;
        return eitherSide((usual) => {
            const beyond = labels.filter(
                (l) =>
                    (usual ? l.cx < box.x1 : l.cx > box.x2) &&
                    l.cy > box.y1 &&
                    l.cy < box.y2
            ).length;
            const from = usual ? box.x2 : box.x1 - reach;
            const line = strongest(from, from + reach, (x) =>
                edges.vertical(x, box.y1, box.y2, 1.5 * unit)
            );
            const toward = usual ? "right" : "left";
            const far = S.contactReach * unit;
            return strip(
                members,
                {
                    ...shared,
                    contact:
                        S.wContact * contact(image, members, toward, unit, far),
                    edge:
                        S.wEdge * (usual ? 1 - box.x2 / width : box.x1 / width),
                    outside: -S.wOutside * Math.max(0, beyond - 1),
                    line: S.wLine * line,
                    polar: polar && line < 0.5 ? -S.wPolar : 0,
                    unusual: usual ? 0 : -S.wUnusual * (line < 0.5 ? 2 : 1),
                },
                usual
            );
        });
    });

    const top = (strips: Strip[]): (Strip | undefined)[] => [
        ...strips
            .filter((s) => s.score > S.acceptOne)
            .sort((a, b) => b.score - a.score)
            .slice(0, S.candidates),
        undefined,
    ];
    let best: Pick<AxesResult, "row" | "column" | "score"> = { score: 0 };
    for (const row of top(rows)) {
        for (const column of top(columns)) {
            if (!row && !column) continue;
            // Each strip has to beat "there is no such axis".
            let score =
                (row ? row.score - S.acceptOne : 0) +
                (column ? column.score - S.acceptOne : 0);
            if (row && column) {
                const joint = pairScore(row, column, input);
                if (joint === undefined) continue;
                score += joint;
            }
            if (score > best.score) best = { row, column, score };
        }
    }
    // Two or three categories score too low for the rules above. Where an axis
    // is still missing, a small strip will do if each label faces its own bar.
    const rescue = (strips: Strip[], other: Strip | undefined, axis: "x" | "y") =>
        strips
            .filter((s) => {
                const { members, usual, box } = s;
                // Few labels fit a circle by chance, but not three in a line.
                const score =
                    s.score - (members.length > 2 ? s.parts.polar : 0);
                if (!usual || members.length > S.fewMost) return false;
                if (score + S.wBars <= S.acceptOne) return false;
                if (members.some((m) => other?.members.includes(m))) return false;
                // Outside the other axis: under the column, left of the row.
                const outside =
                    !other ||
                    (axis === "x"
                        ? box.y1 > other.box.y2 - unit
                        : box.x2 < other.box.x1 + unit);
                const toward = axis === "x" ? "up" : "right";
                const far = S.barReach * unit;
                return outside && facesBars(image, members, toward, unit, far) === 1;
            })
            .sort((a, b) => b.score - a.score)
            .at(0);
    best.row ??= rescue(rows, best.column, "x");
    best.column ??= rescue(columns, best.row, "y");
    return { ...dropSharedCorner(best), rows, columns };
}

/** How well a row and a column form the L of one chart. */
function pairScore(
    row: Strip,
    column: Strip,
    { image, unit, labels }: AxesInput
): number | undefined {
    const S = P.strip;
    const shared = row.members.filter((m) => column.members.includes(m)).length;
    if (shared > 1) return undefined;
    let score = 0;
    const rowMid = median(row.members.map((m) => m.cx));
    const columnMid = median(column.members.map((m) => m.cy));
    const rowRight = column.usual
        ? rowMid > column.box.x2
        : rowMid < column.box.x1;
    const columnAbove = row.usual
        ? columnMid < row.box.y1
        : columnMid > row.box.y2;
    score += rowRight ? S.wCorner : -S.wCross;
    score += columnAbove ? S.wCorner : -S.wCross;
    // Tick labels of the two axes meet near the corner of the plot.
    const below = row.usual
        ? row.box.y1 - column.box.y2
        : column.box.y1 - row.box.y2;
    const away = Math.max(0, Math.abs(below) - S.cornerSlack * unit);
    score -= Math.min(S.wAwayMax, (S.wAway * away) / image.height);
    const aside = Math.max(
        0,
        (column.usual
            ? row.box.x1 - column.box.x2
            : column.box.x1 - row.box.x2) -
            S.cornerSlack * unit
    );
    score -= Math.min(S.wAwayMax, (0.5 * S.wAway * aside) / image.width);
    // Two categories are enough for a row that sits right under the column.
    if (row.members.length === 2 && away === 0 && row.parts.line > 0.3)
        score += S.wFew;
    // Of several rows of text under a plot, the ticks are the nearest one.
    const between = labels.filter(
        (l) =>
            !row.members.includes(l) &&
            (row.usual
                ? l.cy < row.box.y1 && l.cy > column.box.y2 + 0.3 * unit
                : l.cy > row.box.y2 && l.cy < column.box.y1 - 0.3 * unit) &&
            l.cx > row.box.x1 &&
            l.cx < row.box.x2
    ).length;
    score -= Math.min(S.wBetweenMax, S.wBetween * between);
    return score;
}

/** A label at the corner goes to the strip whose even spacing needs it. */
function dropSharedCorner({
    row,
    column,
    score,
}: Omit<AxesResult, "rows" | "columns">): Omit<
    AxesResult,
    "rows" | "columns"
> {
    const shared = row?.members.find((m) => column?.members.includes(m));
    if (!row || !column || !shared) return { row, column, score };
    const without = (strip: Strip): Strip => {
        const members = strip.members.filter((m) => m !== shared);
        return { ...strip, members, box: unionRect(members) };
    };
    const loss = (strip: Strip, at: (l: Label) => number) =>
        regularity(strip.members.map(at)) -
        regularity(without(strip).members.map(at));
    if (row.members.length < 3 || column.members.length < 3) {
        return row.members.length > column.members.length
            ? { row: without(row), column, score }
            : { row, column: without(column), score };
    }
    return loss(row, (l) => l.cx) >= loss(column, (l) => l.cy)
        ? { row, column: without(column), score }
        : { row: without(row), column, score };
}

/**
 * Tick labels that wrap onto more lines: takes in the text right below (or
 * above) the row's labels, line by line, as long as it stays with them.
 */
export function absorbWrappedLines(
    row: Strip,
    labels: Label[],
    taken: Label[],
    unit: number
): Strip {
    const members = [...row.members];
    if (members.some((m) => m.kind !== "level")) return row;
    for (let pass = 0; pass < 4; pass++) {
        const next = labels.filter((l) => {
            if (members.includes(l) || taken.includes(l)) return false;
            if (l.kind !== "level") return false;
            return members.some(
                (m) =>
                    Math.max(l.y1, m.y1) - Math.min(l.y2, m.y2) <
                        P.strip.wrapGap * unit &&
                    (l.cy > m.y2 || l.cy < m.y1) &&
                    Math.abs(l.cx - m.cx) < Math.max(unit, 0.25 * m.w) &&
                    l.w < 1.5 * m.w + 2 * unit &&
                    Math.abs(l.line - m.line) < 0.3 * m.line &&
                    colorDistance(l.ink, m.ink) < 60
            );
        });
        // One line under one label may be the axis title, unless it stands far
        // from the middle, where a title would be.
        const middle = (row.box.x1 + row.box.x2) / 2;
        const aside = 0.15 * (row.box.x2 - row.box.x1);
        const [one] = next;
        const alone =
            next.length === 1 &&
            (Math.abs(one.cx - middle) < aside || one.cy < row.box.y2);
        if (!next.length || (pass === 0 && alone)) break;
        members.push(...next);
    }
    return { ...row, members, box: unionRect(members) };
}
