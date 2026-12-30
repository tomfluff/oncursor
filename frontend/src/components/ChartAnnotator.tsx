import {
    ActionIcon,
    Box,
    Button,
    Group,
    Stack,
    Text,
    VisuallyHidden,
} from "@mantine/core";
import { IconCheck, IconX } from "@tabler/icons-react";
import {
    type KeyboardEvent as ReactKeyboardEvent,
    type PointerEvent as ReactPointerEvent,
    useId,
    useRef,
    useState,
} from "react";
import {
    type Handle,
    moveBox,
    type PlacedBox,
    placeBox,
    placedBoxes,
    resizeBox,
} from "../data/box-edit";
import type { ChartBoxes, ChartBoxKind } from "../data/uploaded-chart";
import type { Bbox } from "../types/visualization-types";

type Props = {
    src: string;
    boxes: ChartBoxes;
    onChange: (boxes: ChartBoxes) => void;
    /** Blocks edits, so the boxes can't change after they've been submitted. */
    disabled?: boolean;
};

type Point = { x: number; y: number };

// Colors keep at least 4.5:1 against the white label text. Every box also
// carries its name, so color is never the only way to tell them apart.
const TOOLS: {
    kind: ChartBoxKind;
    label: string;
    color: string;
    hint: string;
}[] = [
    {
        kind: "horizontalAxis",
        label: "Horizontal axis",
        color: "#1864ab",
        hint: "the horizontal axis, including its tick labels and title",
    },
    {
        kind: "verticalAxis",
        label: "Vertical axis",
        color: "#a61e4d",
        hint: "the vertical axis, including its tick labels and title",
    },
    {
        kind: "legend",
        label: "Legend",
        color: "#1e7a36",
        hint: "the legend",
    },
];

// Drags smaller than this are stray clicks, not boxes.
const MIN_BOX_PX = 6;
// A press that moves less than this selects a box and leaves it in place.
const MIN_MOVE_PX = 3;
// How far one press of an arrow key moves a box or its edge.
const KEY_STEP_PX = 2;

const HANDLES: (Handle & { cursor: string })[] = [
    { x: 0, y: -1, cursor: "ns-resize" },
    { x: 0, y: 1, cursor: "ns-resize" },
    { x: -1, y: 0, cursor: "ew-resize" },
    { x: 1, y: 0, cursor: "ew-resize" },
    { x: -1, y: -1, cursor: "nwse-resize" },
    { x: 1, y: 1, cursor: "nwse-resize" },
    { x: 1, y: -1, cursor: "nesw-resize" },
    { x: -1, y: 1, cursor: "nesw-resize" },
];
/** The area that reacts to the pointer; the square inside is smaller. */
const HANDLE_PX = 24;
/** Handles sit a little outside, so a thin box can still be grabbed. */
const HANDLE_OUT_PX = 6;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

const toBbox = (a: Point, b: Point): Bbox => ({
    x1: Math.min(a.x, b.x),
    y1: Math.min(a.y, b.y),
    x2: Math.max(a.x, b.x),
    y2: Math.max(a.y, b.y),
});

/** What the pointer is doing between press and release. */
type Drag = { start: Point; moved: boolean } & (
    | { action: "draw" }
    | { action: "move"; box: PlacedBox }
    | { action: "resize"; box: PlacedBox; handle: Handle }
);

const keyOf = ({ kind, index }: PlacedBox) => `${kind}-${index ?? 0}`;

const BoxOnChart = ({
    bbox,
    label,
    color,
    selected = false,
    secondary = false,
    id,
    hintId,
    disabled = false,
    onKeyDown,
}: {
    bbox: Bbox;
    label: string;
    color: string;
    /** Shows the handles. */
    selected?: boolean;
    /** One of several axes, but not the main one: dashed, outlined tag. */
    secondary?: boolean;
    /** Says which box a press landed on. Without it, only a drawing. */
    id?: string;
    hintId?: string;
    disabled?: boolean;
    onKeyDown?: (e: ReactKeyboardEvent<HTMLDivElement>) => void;
}) => (
    <Box
        className="oc-chart-box"
        data-box={id}
        {...(id && {
            // Arrow keys must reach the box, also with a screen reader.
            role: "application",
            tabIndex: disabled ? -1 : 0,
            "aria-label": `${label} box`,
            "aria-describedby": hintId,
            onKeyDown,
        })}
        style={{
            position: "absolute",
            left: `${bbox.x1 * 100}%`,
            top: `${bbox.y1 * 100}%`,
            width: `${(bbox.x2 - bbox.x1) * 100}%`,
            height: `${(bbox.y2 - bbox.y1) * 100}%`,
            border: `2px ${secondary ? "dashed" : "solid"} ${color}`,
            // The white line keeps the dashes visible on a dark picture.
            boxShadow: secondary || selected ? "0 0 0 2px white" : undefined,
            background: secondary ? undefined : `${color}26`,
            pointerEvents: id && !disabled ? "auto" : "none",
            cursor: "move",
            zIndex: selected ? 2 : 1,
        }}
    >
        <Text
            span
            size="xs"
            fw={600}
            c={secondary ? color : "white"}
            style={{
                position: "absolute",
                // Keep the tag on the chart when the box touches an edge, and
                // beyond the handles, which would cover it.
                ...(bbox.y1 < (selected ? 0.07 : 0.04)
                    ? { top: selected ? "calc(100% + 14px)" : "100%" }
                    : { bottom: selected ? "calc(100% + 14px)" : "100%" }),
                ...(bbox.x1 > 0.7 ? { right: 0 } : { left: 0 }),
                background: secondary ? "white" : color,
                border: secondary ? `1px solid ${color}` : undefined,
                padding: "1px 5px",
                lineHeight: 1.4,
                whiteSpace: "nowrap",
            }}
        >
            {label}
        </Text>
        {selected &&
            !disabled &&
            HANDLES.map(({ x, y, cursor }) => {
                const place = (side: -1 | 0 | 1) =>
                    `calc(${(side + 1) * 50}% + ${side * HANDLE_OUT_PX - HANDLE_PX / 2}px)`;
                return (
                    <span
                        key={`${x} ${y}`}
                        aria-hidden
                        data-handle={`${x} ${y}`}
                        style={{
                            position: "absolute",
                            left: place(x),
                            top: place(y),
                            width: HANDLE_PX,
                            height: HANDLE_PX,
                            display: "grid",
                            placeItems: "center",
                            cursor,
                        }}
                    >
                        <span
                            style={{
                                width: 12,
                                height: 12,
                                background: "white",
                                border: `3px solid ${color}`,
                            }}
                        />
                    </span>
                );
            })}
    </Box>
);

/**
 * Lets the user mark a chart's axes and legend by dragging boxes over it, and
 * move and resize the boxes that are there, whether drawn or found. One box
 * per kind, because Dynamic Context has one slot for each: drawing again
 * replaces the box. Boxes are normalized 0..1 to the image. When automatic
 * analysis found more axes in a direction, the others are dashed; each can be
 * adjusted on its own, but a box drawn anew replaces them all.
 */
const ChartAnnotator = ({ src, boxes, onChange, disabled = false }: Props) => {
    const [activeKind, setActiveKind] =
        useState<ChartBoxKind>("horizontalAxis");
    const [draft, setDraft] = useState<Bbox | null>(null);
    const [grabbed, setGrabbed] = useState<string | null>(null);
    const areaRef = useRef<HTMLDivElement>(null);
    const drag = useRef<Drag | null>(null);
    const hintId = useId();

    const activeTool = TOOLS.find((tool) => tool.kind === activeKind)!;
    const placed = placedBoxes(boxes);

    const areaSize = () => {
        const rect = areaRef.current!.getBoundingClientRect();
        return { width: rect.width, height: rect.height };
    };
    const pointFromEvent = (e: ReactPointerEvent<HTMLDivElement>): Point => {
        const rect = e.currentTarget.getBoundingClientRect();
        return {
            x: clamp01((e.clientX - rect.left) / rect.width),
            y: clamp01((e.clientY - rect.top) / rect.height),
        };
    };
    const resized = (box: Bbox, handle: Handle, dx: number, dy: number) => {
        const { width, height } = areaSize();
        return resizeBox(box, handle, dx, dy, {
            width: MIN_BOX_PX / width,
            height: MIN_BOX_PX / height,
        });
    };

    const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        // A second finger must not take over the drag of the first.
        if (disabled || e.button !== 0 || !e.isPrimary) return;
        // Keeps the drag alive when the pointer leaves the image.
        e.currentTarget.setPointerCapture(e.pointerId);
        const start = pointFromEvent(e);
        const target = e.target as Element;
        const element = target.closest<HTMLElement>("[data-box]");
        const box = placed.find((b) => keyOf(b) === element?.dataset.box);
        if (!element || !box) {
            drag.current = { action: "draw", start, moved: false };
            return;
        }
        // The arrow keys then work on the box that was pressed.
        e.preventDefault();
        element.focus({ preventScroll: true });
        setActiveKind(box.kind);
        const pulled = target.closest<HTMLElement>("[data-handle]");
        if (pulled) {
            const [x, y] = pulled.dataset.handle!.split(" ").map(Number);
            const handle = { x, y } as Handle;
            drag.current = { action: "resize", box, handle, start, moved: false };
        } else {
            drag.current = { action: "move", box, start, moved: false };
        }
    };

    /** The box as it would be if the pointer were released here. */
    const dragged = (now: Drag, point: Point): Bbox => {
        if (now.action === "draw") return toBbox(now.start, point);
        const dx = point.x - now.start.x;
        const dy = point.y - now.start.y;
        return now.action === "move"
            ? moveBox(now.box.bbox, dx, dy)
            : resized(now.box.bbox, now.handle, dx, dy);
    };

    const stopDrag = () => {
        drag.current = null;
        setDraft(null);
        setGrabbed(null);
    };

    const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        const now = drag.current;
        if (!now || !e.isPrimary) return;
        // The release was missed, for example outside the browser window.
        if (e.buttons === 0) {
            stopDrag();
            return;
        }
        const point = pointFromEvent(e);
        if (!now.moved) {
            const { width, height } = areaSize();
            const far = Math.hypot(
                (point.x - now.start.x) * width,
                (point.y - now.start.y) * height
            );
            if (far < MIN_MOVE_PX) return;
            now.moved = true;
            setGrabbed(now.action === "draw" ? null : keyOf(now.box));
        }
        setDraft(dragged(now, point));
    };

    const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
        const now = drag.current;
        if (!now || !e.isPrimary) return;
        stopDrag();
        if (now.action !== "draw") {
            // A press without a drag only makes this box the selected one.
            const bbox = now.moved
                ? dragged(now, pointFromEvent(e))
                : now.box.bbox;
            if (now.moved || !now.box.main)
                onChange(placeBox(boxes, now.box, bbox));
            return;
        }
        const bbox = dragged(now, pointFromEvent(e));
        const { width, height } = areaSize();
        if (
            (bbox.x2 - bbox.x1) * width < MIN_BOX_PX ||
            (bbox.y2 - bbox.y1) * height < MIN_BOX_PX
        ) {
            return;
        }

        const next = { ...boxes, [activeKind]: bbox };
        onChange(next);
        const nextTool = TOOLS.find((tool) => !next[tool.kind]);
        if (nextTool) setActiveKind(nextTool.kind);
    };

    const handleKeyDown = (
        e: ReactKeyboardEvent<HTMLDivElement>,
        box: PlacedBox
    ) => {
        const step = {
            ArrowLeft: [-1, 0],
            ArrowRight: [1, 0],
            ArrowUp: [0, -1],
            ArrowDown: [0, 1],
        }[e.key];
        if (!step || disabled || drag.current) return;
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        const { width, height } = areaSize();
        const dx = (step[0] * KEY_STEP_PX) / width;
        const dy = (step[1] * KEY_STEP_PX) / height;
        setActiveKind(box.kind);
        onChange(
            placeBox(
                boxes,
                box,
                e.shiftKey
                    ? resized(box.bbox, { x: 1, y: 1 }, dx, dy)
                    : moveBox(box.bbox, dx, dy)
            )
        );
    };

    const clearBox = (kind: ChartBoxKind) => {
        const next = { ...boxes };
        delete next[kind];
        onChange(next);
        setActiveKind(kind);
    };

    const drawing = draft !== null && grabbed === null;

    return (
        <Stack gap="sm">
            <Group gap="sm">
                {TOOLS.map((tool) => (
                    <Group key={tool.kind} gap={2} wrap="nowrap">
                        <Button
                            size="sm"
                            color={tool.color}
                            variant={
                                tool.kind === activeKind ? "filled" : "default"
                            }
                            aria-pressed={tool.kind === activeKind}
                            disabled={disabled}
                            leftSection={
                                boxes[tool.kind] ? (
                                    <IconCheck size={16} aria-hidden />
                                ) : undefined
                            }
                            onClick={() => setActiveKind(tool.kind)}
                        >
                            {tool.label}
                        </Button>
                        {boxes[tool.kind] && (
                            <ActionIcon
                                size={36}
                                variant="subtle"
                                color="gray"
                                aria-label={`Remove ${tool.label} box`}
                                disabled={disabled}
                                onClick={() => clearBox(tool.kind)}
                            >
                                <IconX size={16} />
                            </ActionIcon>
                        )}
                    </Group>
                ))}
            </Group>

            <Text size="sm" aria-live="polite">
                {boxes[activeKind]
                    ? "Drag the box to move it, or a handle to change its size. To draw it again, drag outside the boxes."
                    : `Drag a box around ${activeTool.hint}.`}
            </Text>
            <VisuallyHidden id={hintId}>
                Arrow keys move the box. Shift with the arrow keys changes its
                size.
            </VisuallyHidden>

            <Box style={{ display: "flex", justifyContent: "center" }}>
                <Box
                    ref={areaRef}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerCancel={stopDrag}
                    onLostPointerCapture={stopDrag}
                    style={{
                        position: "relative",
                        display: "inline-block",
                        lineHeight: 0,
                        maxWidth: "100%",
                        outline: "1px solid var(--oc-divider-strong)",
                        background: "var(--oc-chart-surface)",
                        cursor: disabled ? "default" : "crosshair",
                        touchAction: "none",
                        userSelect: "none",
                    }}
                >
                    <img
                        src={src}
                        alt="Uploaded chart"
                        draggable={false}
                        style={{
                            display: "block",
                            width: "auto",
                            height: "auto",
                            maxWidth: "100%",
                            maxHeight: "60vh",
                        }}
                    />
                    {placed.map((box) => {
                        // A box drawn anew replaces all of its kind.
                        if (drawing && box.kind === activeKind) return null;
                        const { label, color } = TOOLS.find(
                            (tool) => tool.kind === box.kind
                        )!;
                        const id = keyOf(box);
                        const held = draft && grabbed === id;
                        const other = grabbed?.startsWith(`${box.kind}-`)
                            ? grabbed !== id
                            : !box.main;
                        return (
                            <BoxOnChart
                                key={id}
                                id={id}
                                hintId={hintId}
                                bbox={held ? draft : box.bbox}
                                label={
                                    box.index === undefined
                                        ? label
                                        : `${label} ${box.index + 1}`
                                }
                                color={color}
                                selected={box.kind === activeKind && !other}
                                secondary={other}
                                disabled={disabled}
                                onKeyDown={(e) => handleKeyDown(e, box)}
                            />
                        );
                    })}
                    {drawing && (
                        <BoxOnChart
                            bbox={draft}
                            label={activeTool.label}
                            color={activeTool.color}
                        />
                    )}
                </Box>
            </Box>
        </Stack>
    );
};

export default ChartAnnotator;
