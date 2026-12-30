import type { ChartAnalyzerInfo } from "./types";

/** True when the browser can hand out a WebGPU adapter (a graphics card). */
const hasGraphicsCard = async (): Promise<boolean> => {
    const gpu = (
        navigator as Navigator & {
            gpu?: { requestAdapter: () => Promise<unknown> };
        }
    ).gpu;
    if (!gpu) return false;
    try {
        return (await gpu.requestAdapter()) !== null;
    } catch {
        return false;
    }
};

/**
 * Methods that are not offered in the deployed app. The legend check hides
 * real legends that are drawn with markers only. The NVIDIA model's licence is
 * undecided and its weights are not in the repository, and our own detector
 * is an early pilot. They all show up on a development server, or in a build
 * made with VITE_ALL_ANALYZERS=1, and never in the deployed app, which does not
 * even contain their code.
 */
// __ALL_ANALYZERS__ is a constant set in vite.config.ts. It must stay the
// direct condition here: the bundler then drops the whole list from the
// deployed app, together with the workers and runtime files it would pull in.
const LOCAL_ONLY_ANALYZERS: ChartAnalyzerInfo[] = !__ALL_ANALYZERS__
    ? []
    : [
        {
            id: "text-roles-checked",
            label: "Accurate, with legend check",
            description:
                "The accurate method, but it shows a legend only if the fast method finds one too. You get fewer legends that aren't there, but it sometimes hides a real one. Downloads about 13 MB once, shared with the accurate method, then takes a few seconds per chart.",
            load: () => import("./text-roles-checked").then((m) => m.default),
        },
        {
            id: "nemotron",
            label: "NVIDIA detector (large download)",
            description:
                "Uses NVIDIA's chart detector to find every label. Downloads about 66 MB once, then takes under a second per chart. Offered only where a graphics card is found.",
            load: () => import("./nemotron").then((m) => m.default),
            // Without a graphics card it takes 10 seconds or more per chart and
            // is no better than the fast method, so it is not offered there.
            available: hasGraphicsCard,
        },
        {
            id: "detector",
            label: "Trained detector (early pilot)",
            description:
                "A small detector trained only on generated charts. It finds axes well, but often mistakes icons and logos around a chart for a legend. Downloads about 10 MB.",
            load: () => import("./detector").then((m) => m.default),
        },
      ];

/**
 * The automatic analysis methods offered in the upload dialog, best default
 * first. Each one is loaded on first use, so none of them adds to the app's
 * initial download.
 */
export const CHART_ANALYZERS: ChartAnalyzerInfo[] = [
    // The first entry is the default method in the upload dialog.
    {
        id: "text-roles",
        label: "Accurate",
        description:
            "Finds the words in the chart, then a small model trained on generated charts decides which are axis labels and legend entries. Downloads about 13 MB once, then takes a few seconds per chart.",
        load: () => import("./text-roles").then((m) => m.default),
    },
    {
        id: "text-geometry",
        label: "Fast",
        description:
            "Finds the words in the chart and works out the axes and legend from how they are arranged, without the trained model. Downloads about 10 MB once, then takes a few seconds per chart.",
        load: () => import("./text-geometry").then((m) => m.default),
    },
    {
        // Not a default: on single charts it was worse than "Accurate" more
        // often than better (see public/models/text-roles/README.md).
        id: "text-roles-panels",
        label: "Several charts",
        description:
            "For a figure with several charts side by side or stacked. It finds the axes of every chart and shows the ones nearest to the pointer. It can mistake a row of printed values, or the numbers beside a colour bar, for an axis. For a single chart, use Accurate. Downloads about 13 MB once, then takes a few seconds per figure.",
        load: () => import("./text-roles-panels").then((m) => m.default),
        thisImageOnly: true,
    },
    ...LOCAL_ONLY_ANALYZERS,
];

export const getAnalyzerInfo = (id: string): ChartAnalyzerInfo | undefined =>
    CHART_ANALYZERS.find((analyzer) => analyzer.id === id);
