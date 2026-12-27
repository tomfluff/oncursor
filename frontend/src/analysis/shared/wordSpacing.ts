/**
 * The text reader puts a space wherever letters stand far apart. Small upright
 * text is often drawn with uneven gaps, so words come out broken: "Numbe r of
 * use rs in m illions". The gaps inside words can be as wide as real spaces,
 * so pixels cannot tell them apart, but a word list can: "illions" is no word
 * and "millions" is.
 */

const MOST_PIECES = 5;

/** Joins the pieces of broken words. `words` holds lower-case words. */
export function mendSpacing(text: string, words: ReadonlySet<string>): string {
    const known = (piece: string) => words.has(piece.toLowerCase());
    /** `suspect`: the line has a broken word, so lone letters may be another. */
    const mend = (pieces: string[], suspect: boolean): string[] => {
        const mended: string[] = [];
        for (let i = 0; i < pieces.length; ) {
            let count = 1;
            for (let n = Math.min(MOST_PIECES, pieces.length - i); n > 1; n--) {
                const run = pieces.slice(i, i + n);
                // Marks may stand around the word but not inside it.
                const parts = [...run];
                parts[0] = parts[0].replace(/^\(/, "");
                parts[n - 1] = parts[n - 1].replace(/[).,:*]+$/, "");
                if (!parts.every((p) => /^[A-Za-z]+$/.test(p))) continue;
                // A capital starts a new word: "Plan A", "T Cells".
                if (parts.slice(1).some((p) => /[A-Z]/.test(p))) continue;
                if (!known(parts.join(""))) continue;
                const broken = parts.some((p) => p.length > 1 && !known(p));
                const lone = parts.some((p) => /^[b-zB-Z]$/.test(p));
                if (!broken && !(suspect && lone)) continue;
                count = n;
                break;
            }
            mended.push(pieces.slice(i, i + count).join(""));
            i += count;
        }
        return mended;
    };
    const pieces = text.split(" ").filter(Boolean);
    const once = mend(pieces, false);
    return (once.length < pieces.length ? mend(once, true) : once).join(" ");
}

/** Reads the word list; without it, texts simply stay as they were read. */
export async function loadWords(url: string): Promise<ReadonlySet<string>> {
    try {
        const response = await fetch(url);
        if (!response.ok) return new Set();
        return new Set((await response.text()).split("\n"));
    } catch {
        return new Set();
    }
}
