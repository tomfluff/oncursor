import type {
    Bbox,
    IAnnotation,
    VisualizationData,
} from "../types/visualization-types";

/**
 * Turns an uploaded image plus the boxes the user drew on it into
 * {@link VisualizationData}, the same shape as the bundled example charts.
 * Everything happens in the browser: the image is kept as a data URL and
 * nothing is sent anywhere.
 */

export type ChartBoxKind = "horizontalAxis" | "verticalAxis" | "legend";

/** One of several axes in the same direction, such as one per panel. */
export interface AxisStrip {
    /** What is shown at the cursor. */
    bbox: Bbox;
    /** What the choice is made by: the labels without the air around them. */
    reach: Bbox;
}

/** The boxes drawn on a chart, normalized 0..1. Every kind is optional. */
export type ChartBoxes = Partial<Record<ChartBoxKind, Bbox>> & {
    /**
     * All axes of a direction, when automatic analysis found more than one.
     * The single box above is one of them. Once the user redraws or removes
     * that box, the list no longer applies: the user's box stands alone.
     */
    axes?: Partial<Record<"horizontalAxis" | "verticalAxis", AxisStrip[]>>;
};

/** Axis names (e.g. "Countries"), when automatic analysis could read them. */
export type AxisTitles = Partial<
    Record<"horizontalAxis" | "verticalAxis", string>
>;

interface ReadImageResult {
    dataUrl: string;
    width: number;
    height: number;
}

/** Read a File into a data URL plus its intrinsic pixel size. */
function readImage(file: File): Promise<ReadImageResult> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () =>
            reject(new Error("Could not read the image file."));
        reader.onload = () => {
            const dataUrl = reader.result as string;
            const img = new Image();
            img.onload = () =>
                resolve({
                    dataUrl,
                    width: img.naturalWidth,
                    height: img.naturalHeight,
                });
            img.onerror = () =>
                reject(new Error("Could not decode the image."));
            img.src = dataUrl;
        };
        reader.readAsDataURL(file);
    });
}

/**
 * One of several axes. Those with the same `parent` share a slot in the
 * overview, which shows the one for the cursor's place.
 */
export interface AxisChoice extends IAnnotation {
    parent: string;
    orientation: "horizontal" | "vertical";
    reach: Bbox;
}

export const isAxisChoice = (a: IAnnotation): a is AxisChoice =>
    a.type === "axis" && "reach" in a;

/** How far past its ends an axis still counts, as a share of the image. */
const REACH_SLACK = 0.02;

/**
 * The axis for a place in the chart: one that covers the cursor's height (or
 * width), first on the usual side (left, below), then the nearest. Position
 * can't tell two scales of the same plot apart; there it means the left one.
 */
export function pickAxis<T extends AxisChoice>(
    axes: T[],
    x: number,
    y: number
): T | undefined {
    const rank = ({ orientation, reach: r }: T): number[] => {
        const upright = orientation === "vertical";
        const [from, to, at] = upright ? [r.y1, r.y2, y] : [r.x1, r.x2, x];
        const middle = upright ? (r.x1 + r.x2) / 2 : (r.y1 + r.y2) / 2;
        const usual = upright ? middle < x : middle > y;
        const missed = Math.max(
            from - REACH_SLACK - at,
            at - to - REACH_SLACK,
            0
        );
        return [missed, usual ? 0 : 1, Math.abs(middle - (upright ? x : y))];
    };
    const before = (a: number[], b: number[]) => {
        const k = a.findIndex((value, i) => value !== b[i]);
        return k >= 0 && a[k] < b[k];
    };
    let best: T | undefined;
    for (const axis of axes)
        if (!best || before(rank(axis), rank(best))) best = axis;
    return best;
}

export const isSameBox = (a: Bbox, b: Bbox) =>
    a.x1 === b.x1 && a.y1 === b.y1 && a.x2 === b.x2 && a.y2 === b.y2;

/** The list of axes, unless the user replaced the box it came with. */
export function severalAxes(
    boxes: ChartBoxes,
    kind: "horizontalAxis" | "verticalAxis"
): AxisStrip[] | undefined {
    const box = boxes[kind];
    const list = boxes.axes?.[kind];
    if (!box || !list || list.length < 2) return undefined;
    return list.some((strip) => isSameBox(strip.bbox, box)) ? list : undefined;
}

/**
 * Convert drawn boxes to overlay annotations. Drawn axes have no tick-label
 * items to infer a direction from, so each one states its orientation.
 */
function boxesToAnnotations(
    boxes: ChartBoxes,
    axisTitles: AxisTitles
): IAnnotation[] {
    const annotations: IAnnotation[] = [];
    const horizontal = severalAxes(boxes, "horizontalAxis");
    const vertical = severalAxes(boxes, "verticalAxis");
    if (horizontal) {
        horizontal.forEach(({ bbox, reach }, i) => {
            const choice: AxisChoice = {
                id: `axis-x-${i}`,
                parent: "axis-x",
                type: "axis",
                orientation: "horizontal",
                bbox,
                reach,
                // Says that there are others, also when two scales share a
                // plot and the one shown may not be the one that is meant.
                text: `1 of ${horizontal.length} axes found`,
            };
            annotations.push(choice);
        });
    } else if (boxes.horizontalAxis) {
        annotations.push({
            id: "axis-x",
            type: "axis",
            orientation: "horizontal",
            bbox: boxes.horizontalAxis,
            text: axisTitles.horizontalAxis,
        });
    }
    if (vertical) {
        vertical.forEach(({ bbox, reach }, i) => {
            const choice: AxisChoice = {
                id: `axis-y-${i}`,
                parent: "axis-y",
                type: "axis",
                orientation: "vertical",
                bbox,
                reach,
                // Says that there are others, also when two scales share a
                // plot and the one shown may not be the one that is meant.
                text: `1 of ${vertical.length} axes found`,
            };
            annotations.push(choice);
        });
    } else if (boxes.verticalAxis) {
        annotations.push({
            id: "axis-y",
            type: "axis",
            orientation: "vertical",
            bbox: boxes.verticalAxis,
            text: axisTitles.verticalAxis,
        });
    }
    if (boxes.legend) {
        annotations.push({ id: "legend", type: "legend", bbox: boxes.legend });
    }
    return annotations;
}

/**
 * Load an uploaded image as a chart. The mini-map, focus box, and
 * magnification work on any image; only Dynamic Context needs the boxes.
 */
export async function loadChartImage(
    file: File,
    boxes: ChartBoxes,
    axisTitles: AxisTitles = {}
): Promise<VisualizationData> {
    const { dataUrl, width, height } = await readImage(file);
    return {
        id: `upload-${Date.now()}`,
        name: file.name,
        pngUrl: dataUrl,
        width,
        height,
        annotations: boxesToAnnotations(boxes, axisTitles),
    };
}
