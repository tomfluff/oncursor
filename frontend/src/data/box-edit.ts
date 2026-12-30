import type { Bbox } from "../types/visualization-types";
import {
    type ChartBoxes,
    type ChartBoxKind,
    isSameBox,
    severalAxes,
} from "./uploaded-chart";

/** Which sides a handle pulls: -1 is left or top, 1 is right or bottom. */
export type Handle = { x: -1 | 0 | 1; y: -1 | 0 | 1 };

const clamp = (value: number, from: number, to: number) =>
    Math.min(Math.max(value, from), to);

/** Moves a box and keeps all of it, and its size, on the image. */
export function moveBox(box: Bbox, dx: number, dy: number): Bbox {
    const x = clamp(dx, -box.x1, 1 - box.x2);
    const y = clamp(dy, -box.y1, 1 - box.y2);
    return { x1: box.x1 + x, y1: box.y1 + y, x2: box.x2 + x, y2: box.y2 + y };
}

/** Pulls the sides of one handle, never past the opposite side. */
export function resizeBox(
    box: Bbox,
    handle: Handle,
    dx: number,
    dy: number,
    least: { width: number; height: number }
): Bbox {
    const next = { ...box };
    // A box that is already smaller than the least size may stay that small.
    const width = Math.min(least.width, box.x2 - box.x1);
    const height = Math.min(least.height, box.y2 - box.y1);
    if (handle.x < 0) next.x1 = clamp(box.x1 + dx, 0, box.x2 - width);
    if (handle.x > 0) next.x2 = clamp(box.x2 + dx, box.x1 + width, 1);
    if (handle.y < 0) next.y1 = clamp(box.y1 + dy, 0, box.y2 - height);
    if (handle.y > 0) next.y2 = clamp(box.y2 + dy, box.y1 + height, 1);
    return next;
}

/** Where a box ends up when the box around it goes from `from` to `to`. */
const carry = (box: Bbox, from: Bbox, to: Bbox): Bbox => {
    const along = (v: number, a1: number, a2: number, b1: number, b2: number) =>
        clamp(b1 + ((v - a1) / (a2 - a1 || 1)) * (b2 - b1), 0, 1);
    return {
        x1: along(box.x1, from.x1, from.x2, to.x1, to.x2),
        y1: along(box.y1, from.y1, from.y2, to.y1, to.y2),
        x2: along(box.x2, from.x1, from.x2, to.x1, to.x2),
        y2: along(box.y2, from.y1, from.y2, to.y1, to.y2),
    };
};

/** A box as it stands on the chart. */
export interface PlacedBox {
    kind: ChartBoxKind;
    bbox: Bbox;
    /** Its place in the list, when there are several axes in a direction. */
    index?: number;
    /** False for the axes besides the one the tool buttons stand for. */
    main: boolean;
}

export function placedBoxes(boxes: ChartBoxes): PlacedBox[] {
    const kinds = ["horizontalAxis", "verticalAxis", "legend"] as const;
    return kinds.flatMap((kind): PlacedBox[] => {
        const bbox = boxes[kind];
        if (!bbox) return [];
        const several =
            kind === "legend" ? undefined : severalAxes(boxes, kind);
        if (!several) return [{ kind, bbox, main: true }];
        const main = several.findIndex((s) => isSameBox(s.bbox, bbox));
        return several.map((strip, index) => ({
            kind,
            bbox: strip.bbox,
            index,
            main: index === main,
        }));
    });
}

/**
 * Gives a box a new place. One of several axes becomes the main one and keeps
 * the others beside it, unlike a box that is drawn anew.
 */
export function placeBox(
    boxes: ChartBoxes,
    { kind, index }: PlacedBox,
    bbox: Bbox
): ChartBoxes {
    const next = { ...boxes, [kind]: bbox };
    if (kind === "legend" || index === undefined) return next;
    const list = boxes.axes?.[kind];
    if (!list) return next;
    const moved = list.map((strip, i) =>
        i === index
            ? { bbox, reach: carry(strip.reach, strip.bbox, bbox) }
            : strip
    );
    return { ...next, axes: { ...boxes.axes, [kind]: moved } };
}
