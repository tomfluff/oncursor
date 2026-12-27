/**
 * Every threshold of the method. Lengths are in units of `h`, the image's
 * typical text height, so they hold for a thumbnail and for a 4000 px export.
 * Shares are of the image's width or height.
 */
export const P = {
    /** Longest side of the pixels the geometry looks at (not of the detector). */
    workSide: 1600,

    /** Air left around the ink in the boxes handed to the app: [x, y]. */
    padStrip: [0.25, 0.25],
    padShare: 0.005,
    padLegend: [0.8, 0.35],

    page: {
        /** A panel covers this share of the image, and its colour is this near
         * the page's (0..255, largest channel). */
        share: 0.15,
        tint: 45,
    },

    label: {
        /** Colour difference (0..255, largest channel) that counts as ink. */
        inkDiff: 36,
        /** Boxes flatter or steeper than this many degrees are upright text. */
        slantFrom: 12,
        slantTo: 78,
    },

    cut: {
        /** Gaps wider than this many glyph heights may separate labels. */
        gap: 0.8,
        /** Gaps wider than this always do. */
        wideGap: 1.5,
        /** Pieces at an even pitch (within this share) are ticks, not words. */
        evenPitch: 0.12,
        /** Narrower gaps tried on crowded rows of at least this many ticks. */
        denseGaps: [0.6, 0.45, 0.3],
        denseCount: 6,
        densePitch: 0.15,
    },

    strip: {
        /** Labels belong to one strip when their edges agree this well. */
        align: 0.5,
        /** Candidate rows and columns compared pairwise. */
        candidates: 25,
        countCap: 8,
        wSpan: 1.5,
        wRegular: 0.7,
        wEdge: 1.0,
        /** Per text box lying further out than the strip (one is the title). */
        wOutside: 0.12,
        /** Two labels alone prove little. */
        wFew: 0.7,
        /** A long line or panel edge between the labels and the plot. */
        wLine: 0.6,
        lineReach: 2.5,
        /** Labels that all face the same thing on the plot's side. */
        wContact: 1.0,
        contactReach: 6,
        /** For up to this many labels that each face a bar of their own. */
        fewMost: 4,
        wBars: 0.7,
        barReach: 12,
        /** Labels with swatches, or on coloured cells, are not ticks. */
        wSwatch: 2.0,
        wCell: 2,
        /** Labels of one axis share size and colour; headings and notes differ. */
        wMixed: 1.0,
        /** Around a circle, only labels along a real line are an axis. */
        wPolar: 1.0,
        /** For an axis at the top or on the right; double without a line. */
        wUnusual: 1.2,
        wCorner: 0.6,
        wCross: 1.0,
        /** The row starts near the column's foot. */
        cornerSlack: 3,
        wAway: 6,
        wAwayMax: 2,
        wBetween: 0.25,
        wBetweenMax: 1,
        /** Least score for one strip; below it, the chart has no such axis. */
        acceptOne: 2.8,
        /** Largest gap between the lines of a wrapped label. */
        wrapGap: 0.8,
    },

    legend: {
        /** A swatch starts this close to its text. */
        swatchGap: 1.8,
        swatchMin: 0.25,
        swatchMax: 4.5,
        /** Breaks this short belong to the sample: dashes, line-marker-line. */
        swatchBreak: 0.6,
        /** A swatch is not much taller than its text line. */
        swatchTall: 2.2,
        /** Entries in one column: edges agree, and lines are this close. */
        lineGap: 2.2,
        /** Further apart when the swatches line up as well. */
        lineGapAligned: 5,
        /** Entries in one row are at most this far apart. */
        rowGap: 10,
        /** Or this far, when their samples have the same size. */
        rowGapAlike: 25,
        maxLine: 1.7,
        /** A legend's frame is this close around its entries. */
        frameReach: 3,
        frameSlack: 1.5,
        /** Entries are shorter than this share of the image's width. */
        maxWidth: 0.4,
        /** The same when each entry has a clear sample of its own colour. */
        maxWidthSure: 0.6,
        accept: 1.5,
    },

    textLegend: {
        /** Least distance from grey for a text to count as coloured. */
        tint: 28,
        /** Names are at least this many text heights long; numbers are not. */
        name: 2.6,
        most: 8,
    },

    title: {
        /** The title is at most this far from the tick labels. */
        reach: 3,
        /** Its middle is this close to theirs, as a share of their length. */
        offCenter: 0.2,
        /** A second line of the same title follows within this distance. */
        wrap: 1.7,
    },

    /** Turns scores into a 0..1 confidence: the score that means 0.5, slope. */
    confidence: { axis: [2.8, 1.2], legend: [1.5, 1] },
};
