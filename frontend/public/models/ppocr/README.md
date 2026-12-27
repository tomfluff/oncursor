# Text models

Used by the automatic chart analysis, in the browser (see `src/analysis/shared/textDetector.ts`).

| File | What it does | Size |
|---|---|---|
| `PP-OCRv6_tiny_det.onnx` | Finds lines of text | 1.8 MB |
| `PP-OCRv6_tiny_rec.onnx` | Reads a line of text (axis names only) | 4.5 MB |
| `PP-OCRv6_tiny_rec.dict.json` | The characters the reader knows | 48 KB |
| `words-en.txt` | English words, to mend names read as "m illions" (see `src/analysis/shared/wordSpacing.ts`) | 0.6 MB, 0.2 MB compressed |

Origin: PaddleOCR's PP-OCRv6 models by the PaddlePaddle authors, unchanged from https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_det_onnx and https://huggingface.co/PaddlePaddle/PP-OCRv6_tiny_rec_onnx (checked by SHA-256 on 2026-12-25). The dictionary is the character list from the reader's own configuration file, saved as JSON.

Licence: Apache License 2.0 (https://github.com/PaddlePaddle/PaddleOCR/blob/main/LICENSE).

The word list is from SCOWL, under its own permissive licence, which asks for its notice to be kept: see `words-en.LICENSE.txt`.
