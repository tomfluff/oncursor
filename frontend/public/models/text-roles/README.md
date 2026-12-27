# Models for the text-roles, text-roles-checked and text-roles-panels chart analyzers

- `roles-full1.onnx` (3.6 MB): three small transformers of the same kind (0.56 million parameters each, trained with different random seeds, answers averaged, weights stored in half precision). They give each text box of a chart its role: tick label, legend entry, title and so on. They see where the boxes stand and what surrounds them, not the picture.
- **Origin:** trained from scratch for this app on 15,315 synthetic charts generated for it. No third-party weights, and no real chart was used for training.
- **Licence:** same as the app (AGPL-3.0).
- **Tested:** Chart OK 90.0% [86.2, 93.5] on the main sources of a sealed test of real charts (2026-12-25). Trained as `s-full-1`, `-2`, `-3`.
- `roles-panel1.onnx` (3.6 MB), used by text-roles-panels only: the same recipe and the same 15,315 synthetic charts, but the tick labels of every panel count as tick labels in training. Three new seeds, averaged. **Origin and licence:** as above; no third-party weights and no real chart. **Tested:** on 33 held-out paper figures with several panels (2026-12-25) the right axis was shown at 88% (vertical) and 89% (horizontal) of the cursor positions. Those numbers belong to an earlier rule for choosing the axis, which had a fault where strips cross. The rule in the app corrects it and has development numbers only: 93.3% and 94.2% on 32 figures, which may be too optimistic, with positions without horizontal labels up from 2.7% to 3.6%. No sealed test on ordinary charts. Trained as `s-panel-1`, `-2`, `-3`.

The analyzers also use the text models in `../ppocr/`; see the README there.

Give a new model a new file name: browsers keep the old file under its old name.

Both files had the export tool's debugging notes removed (the file paths of the training computer); the weights are untouched and the answers are identical.
