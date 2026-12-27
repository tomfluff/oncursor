import type { ChartAnalyzer } from "../types";

/**
 * Evaluation baseline, not offered to users: always predicts where axes
 * usually sit, without looking at the image. A real method has to beat it.
 */
const priorBaseline: ChartAnalyzer = {
    async analyze() {
        return {
            boxes: {
                horizontalAxis: { x1: 0.1, y1: 0.88, x2: 0.95, y2: 0.95 },
                verticalAxis: { x1: 0.03, y1: 0.08, x2: 0.1, y2: 0.88 },
            },
        };
    },
};

export default priorBaseline;
