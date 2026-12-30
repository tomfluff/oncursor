import { Button, Group, NativeSelect, Text } from "@mantine/core";
import { IconWand } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { CHART_ANALYZERS, getAnalyzerInfo } from "../analysis/registry";
import type { ChartAnalysisResult } from "../analysis/types";
import type { ChartBoxKind } from "../data/uploaded-chart";

type Props = {
    file: File;
    disabled?: boolean;
    /** Goes up whenever the user draws or removes a box by hand. */
    manualEdits?: number;
    onResult: (result: ChartAnalysisResult) => void;
};

const METHOD_KEY = "oncursor-analyzer";

const PART_NAMES: Record<ChartBoxKind, string> = {
    horizontalAxis: "horizontal axis",
    verticalAxis: "vertical axis",
    legend: "legend",
};

const readSavedMethod = (): string => {
    try {
        const saved = localStorage.getItem(METHOD_KEY);
        const info = saved ? getAnalyzerInfo(saved) : undefined;
        if (info && !info.thisImageOnly) return info.id;
    } catch {
        // Storage can be blocked; the default method still works.
    }
    return CHART_ANALYZERS[0]?.id ?? "";
};

const joinNames = (names: string[], last = "and"): string =>
    names.length === 1
        ? names[0]
        : `${names.slice(0, -1).join(", ")} ${last} ${names[names.length - 1]}`;

/** What to know when a chart has several axes in one direction. */
const describeSeveral = ({ axes }: ChartAnalysisResult["boxes"]): string => {
    const across = axes?.horizontalAxis?.length ?? 0;
    const upright = axes?.verticalAxis?.length ?? 0;
    if (!across && !upright) return "";
    const counts = [
        ...(across ? [`${across} horizontal axes`] : []),
        ...(upright ? [`${upright} vertical axes`] : []),
    ];
    const scales = upright
        ? " If two vertical axes belong to the same plot, only the left one is shown."
        : "";
    return ` This chart seems to have ${joinNames(counts)}. The solid box marks one of them and the dashed boxes the others. Dynamic Context shows the one nearest to the pointer.${scales} You can adjust each of them. Drawing a new box replaces them all.`;
};

const describeResult = (result: ChartAnalysisResult): string => {
    const kinds = Object.keys(PART_NAMES) as ChartBoxKind[];
    const found = kinds
        .filter((kind) => result.boxes[kind])
        .map((kind) => PART_NAMES[kind]);
    const missing = kinds
        .filter((kind) => !result.boxes[kind])
        .map((kind) => PART_NAMES[kind]);
    if (found.length === 0) {
        return "Found no axes or legend. You can draw the boxes yourself.";
    }
    const several = describeSeveral(result.boxes);
    const check = `Check the boxes and adjust any that are off.${several}`;
    if (missing.length === 0) return `Found the ${joinNames(found)}. ${check}`;
    // A chart may simply not have the missing part, so this is not an error.
    return `Found the ${joinNames(found)}, but no ${joinNames(missing, "or")}. ${check} If the chart has a ${joinNames(missing, "or")}, draw ${missing.length === 1 ? "it" : "them"} yourself.`;
};

/**
 * Finds the axes and legend in the uploaded chart automatically, in the
 * browser, and hands the boxes to the dialog for the user to check.
 */
const AutoDetect = ({
    file,
    disabled = false,
    manualEdits = 0,
    onResult,
}: Props) => {
    const [method, setMethod] = useState(readSavedMethod);
    const [running, setRunning] = useState(false);
    const [status, setStatus] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);
    const abortRef = useRef<AbortController | null>(null);
    // Methods that need particular hardware join the list once it is found.
    const [offered, setOffered] = useState(() =>
        CHART_ANALYZERS.filter((analyzer) => !analyzer.available)
    );

    useEffect(() => {
        let cancelled = false;
        const conditional = CHART_ANALYZERS.filter((a) => a.available);
        if (conditional.length === 0) return;
        Promise.all(
            conditional.map((a) => a.available!().catch(() => false))
        ).then((flags) => {
            if (cancelled) return;
            const usable = new Set(
                conditional.filter((_, i) => flags[i]).map((a) => a.id)
            );
            setOffered(
                CHART_ANALYZERS.filter(
                    (a) => !a.available || usable.has(a.id)
                )
            );
        });
        return () => {
            cancelled = true;
        };
    }, []);

    // A result for a previous image must never land on the current one.
    useEffect(() => {
        setStatus(null);
        setFailed(false);
        setMethod((id) =>
            getAnalyzerInfo(id)?.thisImageOnly ? readSavedMethod() : id
        );
        return () => abortRef.current?.abort();
    }, [file]);

    // The user's own boxes win: a run that is still going must not replace
    // what was drawn in the meantime, nor change the boxes while they are
    // being handed over ("Use chart").
    const stopRun = (message: string | null) => {
        const controller = abortRef.current;
        if (!controller) return;
        abortRef.current = null;
        controller.abort();
        setRunning(false);
        setStatus(message);
    };
    useEffect(() => {
        stopRun(
            "Stopped automatic detection, because you changed a box yourself. Your boxes are kept."
        );
        // Only a new hand edit stops a run.
    }, [manualEdits]);
    useEffect(() => {
        if (disabled) stopRun(null);
    }, [disabled]);

    // A remembered method may not be offered on this device (yet).
    const info = offered.find((a) => a.id === method) ?? offered[0];
    if (!info) return null;

    const run = async () => {
        abortRef.current?.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setRunning(true);
        setFailed(false);
        setStatus("Preparing…");
        try {
            const analyzer = await info.load();
            const bitmap = await createImageBitmap(file);
            try {
                const result = await analyzer.analyze(bitmap, {
                    signal: controller.signal,
                    onProgress: ({ stage, ratio }) => {
                        if (controller.signal.aborted) return;
                        setStatus(
                            ratio === undefined
                                ? `${stage}…`
                                : `${stage}… ${Math.round(ratio * 100)}%`
                        );
                    },
                });
                if (controller.signal.aborted) return;
                onResult(result);
                setStatus(describeResult(result));
            } finally {
                bitmap.close();
            }
        } catch (e) {
            if (controller.signal.aborted) return;
            console.error("Chart analysis failed", e);
            setFailed(true);
            setStatus(
                "Automatic detection didn't work for this image. You can draw the boxes yourself."
            );
        } finally {
            if (abortRef.current === controller) {
                abortRef.current = null;
                setRunning(false);
            }
        }
    };

    const chooseMethod = (id: string) => {
        setMethod(id);
        if (getAnalyzerInfo(id)?.thisImageOnly) return;
        try {
            localStorage.setItem(METHOD_KEY, id);
        } catch {
            // Not being able to remember the choice is harmless.
        }
    };

    return (
        <div>
            <Group gap="sm" align="flex-end">
                <Button
                    leftSection={<IconWand size={16} aria-hidden />}
                    variant="light"
                    loading={running}
                    disabled={disabled}
                    onClick={run}
                >
                    Detect automatically
                </Button>
                {offered.length > 1 && (
                    <NativeSelect
                        aria-label="Detection method"
                        value={info.id}
                        disabled={disabled || running}
                        onChange={(e) => chooseMethod(e.currentTarget.value)}
                        data={offered.map((a) => ({
                            value: a.id,
                            label: a.label,
                        }))}
                    />
                )}
            </Group>
            <Text size="xs" c="dimmed" mt={4}>
                {info.description}
            </Text>
            <Text
                size="sm"
                mt={4}
                c={failed ? "red" : undefined}
                role="status"
                aria-live="polite"
            >
                {status}
            </Text>
        </div>
    );
};

export default AutoDetect;
