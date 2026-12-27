import {
    dominantColor,
    sampleQuad,
    type Point,
    type Raster,
    type Rect,
} from "../../shared/raster";
import { quadBounds, type TextBox } from "../../shared/textDetector";
import { colorDistance, median } from "./labels";
import { P } from "./params";

/** A run of ink along a text line: letters, a word or a colour swatch. */
interface Piece {
    from: number;
    to: number;
    color: number[];
    /** Share of its bounding box that is ink. */
    fill: number;
    tall: number;
    /** Share of pixels that match their mirror image, both ways. */
    symmetry: number;
    /** The least-inked side of its outline: near 1 only for a drawn box. */
    outline: number;
    /** Height of its ink at the two ends, and how far off the middle it is. */
    ends: number;
    offset: number;
}

const HEIGHT = 32;

/**
 * The detector finds lines of text, not labels: a dense row of ticks comes
 * back as one line, and so does a horizontal legend with its swatches. This
 * cuts each line at colour swatches and at gaps that separate labels, while
 * leaving the words of a phrase together.
 */
export function cutLines(image: Raster, lines: TextBox[]): TextBox[] {
    return lines.flatMap((line) => cutLine(image, line));
}

function cutLine(image: Raster, box: TextBox): TextBox[] {
    const [a, b, , d] = box.quad;
    const sideA = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const sideB = Math.hypot(d[0] - a[0], d[1] - a[1]);
    const upright = sideB > sideA;
    const long = Math.max(sideA, sideB);
    const short = Math.min(sideA, sideB);
    if (long < 1.8 * short) return [box];
    const w = Math.min(3000, Math.round((HEIGHT * long) / short));
    const strip = upright
        ? sampleQuad(image, a, d, b, w, HEIGHT)
        : sampleQuad(image, a, b, d, w, HEIGHT);
    const { pieces, glyph } = findPieces(strip);
    if (pieces.length < 2) return [box];

    const isSwatch = upright ? () => false : swatchTest(pieces, glyph);
    const segments: Piece[][] = [[]];
    for (const piece of pieces) {
        if (isSwatch(piece)) segments.push([]);
        else segments[segments.length - 1].push(piece);
    }
    const spans = segments
        .filter((segment) => segment.length)
        .flatMap((segment) => splitLabels(segment, glyph));
    if (!spans.length) return [box];
    if (spans.length === 1 && segments.length === 1) return [box];

    const pad = 0.12 * HEIGHT;
    const mix = (p: Point, q: Point, f: number): Point => [
        p[0] + (q[0] - p[0]) * f,
        p[1] + (q[1] - p[1]) * f,
    ];
    return spans.map(([from, to]) => {
        const f0 = Math.max(0, from - pad) / w;
        const f1 = Math.min(w, to + pad) / w;
        const [p, q, r, t] = box.quad;
        const quad: TextBox["quad"] = upright
            ? [mix(p, t, f0), mix(q, r, f0), mix(q, r, f1), mix(p, t, f1)]
            : [mix(p, q, f0), mix(p, q, f1), mix(t, r, f1), mix(t, r, f0)];
        return { ...box, quad, ...quadBounds(quad) };
    });
}

/** Finds the runs of ink, and the height of the glyphs, in an upright line. */
function findPieces(strip: Raster): { pieces: Piece[]; glyph: number } {
    const { width: w, height: h, data } = strip;
    const { color: paper } = dominantColor(strip, { x1: 0, y1: 0, x2: w, y2: h });
    const diff = new Uint8Array(w * h);
    let strongest = 0;
    for (let i = 0; i < w * h; i++) {
        const d = colorDistance(data.subarray(i * 4, i * 4 + 3), paper);
        diff[i] = d;
        strongest = Math.max(strongest, d);
    }
    // Pale swatches count too, so the cut is low; blur around letters is not
    // a concern because gaps are measured against the glyph height.
    const cut = Math.max(20, 0.16 * strongest);
    // The outer rows may hold tick marks or an axis line; use the middle.
    const top = Math.round(0.16 * h);
    const bottom = h - top;
    const pieces: Piece[] = [];
    const rowInk = new Uint32Array(h);
    let from = -1;
    const close = (to: number) => {
        const sum = [0, 0, 0];
        let count = 0;
        let y1 = h;
        let y2 = 0;
        for (let y = top; y < bottom; y++) {
            for (let x = from; x < to; x++) {
                const i = y * w + x;
                if (diff[i] <= cut) continue;
                for (let k = 0; k < 3; k++) sum[k] += data[i * 4 + k];
                count++;
                y1 = Math.min(y1, y);
                y2 = Math.max(y2, y + 1);
            }
        }
        pieces.push({
            from,
            to,
            color: sum.map((v) => v / count),
            fill: count / ((to - from) * (y2 - y1)),
            tall: y2 - y1,
            ...shape(diff, w, { x1: from, x2: to, y1, y2 }, cut),
        });
        from = -1;
    };
    let empty = 0;
    for (let x = 0; x < w; x++) {
        let ink = false;
        for (let y = top; y < bottom; y++) {
            if (diff[y * w + x] > cut) {
                ink = true;
                rowInk[y]++;
            }
        }
        if (ink) {
            if (from < 0) from = x;
            empty = 0;
        } else if (from >= 0 && ++empty > 0.16 * h) {
            close(x - empty + 1);
            empty = 0;
        }
    }
    if (from >= 0) close(w - empty);
    // A swatch may almost touch its text (Excel leaves two pixels), so solid
    // blocks at the start of a piece are cut off without waiting for a gap.
    // The same goes for a line sample, with or without a marker on it.
    for (let i = 0; i < pieces.length; i++) {
        const { from: a, to: b } = pieces[i];
        const block = blockEnd(diff, w, a, b, top, bottom, cut);
        const end =
            block < a + 0.3 * (bottom - top)
                ? strokeEnd(diff, w, a, b, top, bottom, cut)
                : block;
        if (end <= a || end > b - 3) continue;
        pieces.splice(i, 1);
        const at = pieces.length;
        from = a;
        close(end);
        let next = end;
        while (next < b && !columnInk(diff, w, next, top, bottom, cut)) next++;
        from = next;
        close(b);
        pieces.splice(i, 0, ...pieces.splice(at));
        i++;
    }
    const glyph = Math.max(0.4 * h, median(pieces.map((p) => p.tall)));
    return { pieces, glyph };
}

/** What tells a square, a disc or a line with a marker from a letter. */
function shape(
    diff: Uint8Array,
    w: number,
    { x1, x2, y1, y2 }: Rect,
    cut: number
): Pick<Piece, "symmetry" | "outline" | "ends" | "offset"> {
    const ink = (x: number, y: number) => diff[y * w + x] > cut;
    let same = 0;
    for (let y = y1; y < y2; y++) {
        for (let x = x1; x < x2; x++) {
            const own = ink(x, y);
            if (own === ink(x, y1 + y2 - 1 - y)) same++;
            if (own === ink(x1 + x2 - 1 - x, y)) same++;
        }
    }
    const area = Math.max(1, (x2 - x1) * (y2 - y1));
    // Blur rounds the corners off, so each side is read two pixels deep.
    const side = (from: number, to: number, at: (v: number, d: number) => boolean) => {
        let n = 0;
        for (let v = from; v < to; v++)
            if (at(v, 0) || at(v, 1) || at(v, 2)) n++;
        return n / Math.max(1, to - from);
    };
    const outline = Math.min(
        side(y1, y2, (y, d) => ink(Math.min(x2 - 1, x1 + d), y)),
        side(y1, y2, (y, d) => ink(Math.max(x1, x2 - 1 - d), y)),
        side(x1, x2, (x, d) => ink(x, Math.min(y2 - 1, y1 + d))),
        side(x1, x2, (x, d) => ink(x, Math.max(y1, y2 - 1 - d)))
    );
    const reach = Math.max(1, Math.round(0.12 * (x2 - x1)));
    let ends = 0;
    let offset = 0;
    for (let x = x1; x < x2; x++) {
        if (x >= x1 + reach && x < x2 - reach) continue;
        let a = y1;
        let b = y2 - 1;
        while (a < y2 && !ink(x, a)) a++;
        while (b > a && !ink(x, b)) b--;
        if (a === y2) continue;
        ends = Math.max(ends, b - a + 1);
        offset = Math.max(offset, Math.abs((a + b + 1) / 2 - HEIGHT / 2));
    }
    return { symmetry: same / (2 * area), outline, ends, offset };
}

const columnInk = (
    diff: Uint8Array,
    w: number,
    x: number,
    top: number,
    bottom: number,
    cut: number
): number => {
    let n = 0;
    for (let y = top; y < bottom; y++) if (diff[y * w + x] > cut) n++;
    return n;
};

/**
 * Where a solid shape starting at column `a` ends: columns whose ink is one
 * tall run without holes. Letters have holes, thin bars or narrow stems.
 */
function blockEnd(
    diff: Uint8Array,
    w: number,
    a: number,
    b: number,
    top: number,
    bottom: number,
    cut: number
): number {
    let x = a;
    for (; x < b; x++) {
        let y1 = top;
        let y2 = bottom - 1;
        while (y1 < bottom && diff[y1 * w + x] <= cut) y1++;
        while (y2 > y1 && diff[y2 * w + x] <= cut) y2--;
        const tall = y2 - y1 + 1;
        const solid = columnInk(diff, w, x, top, bottom, cut) >= tall - 1;
        // The rounded sides of a circle are allowed to be short.
        const enough = x - a < 4 ? 0.12 : 0.35;
        if (!solid || tall < enough * (bottom - top)) break;
    }
    return x;
}

/**
 * Where a line sample starting at column `a` ends: a thin stroke at half
 * height that every column shares, whatever marker sits on it, and that is
 * thin again at its far end. Returns `a` when there is none.
 */
function strokeEnd(
    diff: Uint8Array,
    w: number,
    a: number,
    b: number,
    top: number,
    bottom: number,
    cut: number
): number {
    const high = bottom - top;
    const thin = 0.34 * high;
    /** First and last inked row of a column. */
    const extent = (x: number): [number, number] | undefined => {
        let y1 = top;
        let y2 = bottom - 1;
        while (y1 < bottom && diff[y1 * w + x] <= cut) y1++;
        while (y2 > y1 && diff[y2 * w + x] <= cut) y2--;
        return y1 < bottom ? [y1, y2] : undefined;
    };
    const isStroke = (at: [number, number] | undefined) =>
        at !== undefined &&
        at[1] - at[0] < thin &&
        Math.abs((at[0] + at[1] + 1) / 2 - HEIGHT / 2) < 0.2 * HEIGHT;
    const first = extent(Math.min(b - 1, a + 2));
    if (!first || !isStroke(first)) return a;
    const level = Math.round((first[0] + first[1]) / 2);
    let end = a;
    let blank = 0;
    for (let x = a; x < b; x++) {
        const at = extent(x);
        if (!at) {
            blank++;
            continue;
        }
        // After a break only another dash belongs to the sample.
        if (blank && (blank > 0.35 * high || !isStroke(extent(Math.min(b - 1, x + 1)))))
            break;
        blank = 0;
        const crossed = [-1, 0, 1].some(
            (dy) => diff[(level + dy) * w + x] > cut
        );
        if (!crossed) return a;
        end = x + 1;
    }
    const long = end - a > 0.9 * high && end - a < 6 * high;
    const tail = Math.max(2, Math.round(0.08 * (end - a)));
    for (let x = end - tail; long && x < end - 1; x++)
        if (extent(x) && !isStroke(extent(x))) return a;
    return long ? end : a;
}

/** Which pieces are colour samples rather than text. */
function swatchTest(pieces: Piece[], glyph: number) {
    // The text's colour is the one shared by the most ink.
    const weight = (p: Piece) =>
        pieces
            .filter((q) => colorDistance(p.color, q.color) < 50)
            .reduce((sum, q) => sum + (q.to - q.from) * (1.2 - q.fill), 0);
    const text = pieces.reduce((m, p) => (weight(p) > weight(m) ? p : m));
    // A line sample, dashed or with a marker, in the text's own colour: thin
    // strokes at half height, together longer than any hyphen.
    const strokes = new Set<Piece>();
    let run: Piece[] = [];
    const finish = () => {
        if (!run.length) return;
        const length = run[run.length - 1].to - run[0].from;
        const least = run[0] === pieces[0] ? 0.9 : 1.3;
        if (length > least * glyph) run.forEach((p) => strokes.add(p));
        run = [];
    };
    for (const piece of pieces) {
        const thin =
            piece.ends < 0.36 * glyph && piece.offset < 0.2 * HEIGHT;
        const last = run[run.length - 1];
        if (!thin || (last && piece.from - last.to > glyph)) finish();
        if (thin) run.push(piece);
    }
    finish();
    return (piece: Piece) => {
        if (strokes.has(piece)) return true;
        const width = piece.to - piece.from;
        if (width < 0.35 * glyph || width > 4 * glyph) return false;
        const differs = colorDistance(piece.color, text.color) > 60;
        const block = piece.fill > 0.72 && piece.tall > 0.4 * glyph;
        const dash = piece.tall < 0.4 * glyph && width > 0.9 * glyph;
        // In the text's own colour, only a full square is not a letter.
        const solid =
            piece.fill > 0.92 && piece.tall > 0.6 * glyph && width > 0.55 * glyph;
        // A line with a marker on it fills only half its box, but evenly.
        const drawn =
            piece.symmetry > 0.88 && piece.fill > 0.45 && width > 0.7 * glyph;
        const openBox =
            piece.outline > 0.95 &&
            piece.tall > 0.6 * glyph &&
            width > 0.6 * glyph &&
            width < 3 * glyph;
        // Grey samples beside grey text: shape has to make up for colour.
        const disc =
            colorDistance(piece.color, text.color) > 30 &&
            piece.symmetry > 0.93 &&
            piece.fill > 0.74 &&
            width > 0.7 * glyph;
        return differs ? block || dash || drawn : solid || openBox || disc;
    };
}

/** Joins pieces whose gap is at most `gap`. */
function joinPieces(pieces: Piece[], gap: number): [number, number][] {
    const spans: [number, number][] = [];
    for (const { from, to } of pieces) {
        const last = spans[spans.length - 1];
        if (last && from - last[1] <= gap) last[1] = to;
        else spans.push([from, to]);
    }
    return spans;
}

/** Whether the spans' middles, or their near or far ends, are evenly spaced. */
function evenlySpaced(spans: [number, number][], tolerance: number): boolean {
    const keys = [
        ([from, to]: [number, number]) => (from + to) / 2,
        ([from]: [number, number]) => from,
        ([, to]: [number, number]) => to,
    ];
    return keys.some((key) => {
        const at = spans.map(key);
        const pitch = at.slice(1).map((c, i) => c - at[i]);
        const mean = pitch.reduce((x, y) => x + y, 0) / pitch.length;
        return pitch.every((p) => Math.abs(p - mean) < tolerance * mean);
    });
}

/** Cuts a run of text where the gaps separate labels, not words. */
function splitLabels(pieces: Piece[], glyph: number): [number, number][] {
    const spans = joinPieces(pieces, P.cut.gap * glyph);
    if (spans.length > 1) {
        const gaps = spans.slice(1).map(([from], i) => from - spans[i][1]);
        if (Math.max(...gaps) > P.cut.wideGap * glyph) return spans;
    }
    if (spans.length >= 3 && evenlySpaced(spans, P.cut.evenPitch)) return spans;
    // A crowded axis leaves less air than that. Many pieces at one pitch are
    // ticks all the same: the words of a sentence differ in length.
    for (const gap of P.cut.denseGaps) {
        const dense = joinPieces(pieces, gap * glyph);
        if (
            dense.length >= P.cut.denseCount &&
            dense.length > spans.length &&
            evenlySpaced(dense, P.cut.densePitch)
        )
            return dense;
    }
    // Uneven gaps about as wide as a glyph is tall: words of one phrase.
    return [[pieces[0].from, pieces[pieces.length - 1].to]];
}
