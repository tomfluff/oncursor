# Models for the text-roles, text-roles-checked and text-roles-panels chart analyzers

- `roles-full1.onnx` (3.6 MB): three small transformers of the same kind (0.56 million parameters each, trained with different random seeds, answers averaged, weights stored in half precision). They give each text box of a chart its role: tick label, legend entry, title and so on. They see where the boxes stand and what surrounds them, not the picture.
- **Origin:** trained from scratch for this app on 15,315 synthetic charts generated for it. No third-party weights, and no real chart was used for training.
- **Licence:** same as the app (AGPL-3.0).
- **Tested:** Chart OK 90.0% [86.2, 93.5] on the main sources of a sealed test of real charts (2026-12-25). Trained as `s-full-1`, `-2`, `-3`.
- `roles-panel1.onnx` (3.6 MB), used by text-roles-panels only: the same recipe and the same 15,315 synthetic charts, but the tick labels of every panel count as tick labels in training. Three new seeds, averaged. **Origin and licence:** as above; no third-party weights and no real chart. **Tested:** once, on 60 new research figures with several charts (2026-12-29), with the rule for choosing the axis that is in the app. The correct axis was shown at 88.7% [83, 94] (vertical) and 87.3% [80, 93] (horizontal) of the cursor positions, against 54.0% and 57.1% with `roles-full1.onnx`. Another chart's axis was shown at 3.7% and 5.4%, against 41.4% and 36.8%. Legends were not part of this test. **On single charts it is not a replacement for `roles-full1.onnx`:** of 100 figures with one chart, 6 got worse and 2 got better, and the limit set before the test was 3 worse. That is why the app offers it for figures with several charts only. Trained as `s-panel-1`, `-2`, `-3`.

The analyzers also use the text models in `../ppocr/`; see the README there.

Give a new model a new file name: browsers keep the old file under its old name.

Both files had the export tool's debugging notes removed (the file paths of the training computer); the weights are untouched and the answers are identical.
