# OCR models

Shamil runs OCR **offline**. It loads every `*.traineddata` / `*.traineddata.gz` file in this folder into tesseract.js and runs them together. Your custom model goes first, then Arabic, then English.

- `ara.traineddata.gz` and `eng.traineddata.gz` are copied here automatically by `npm install`.

## Add the Lisān ud-Daʿwat (LSD) model

1. Get the LSD recogniser as a **Tesseract LSTM model**: a file named like `lsd.traineddata`.
2. Copy it into this folder.
3. Restart Shamil. The terminal then shows `OCR ready: lsd + ara + eng`.

### If the al-jisr model is in another format

The al-jisr.org LSD/Arabic OCR may be an ONNX, PyTorch, or Kraken model rather than a Tesseract model. In that case it needs an adapter:

- Add a function in `server/ocr.js` that takes an image buffer and returns `{ text, confidence }`. `onnxruntime-node` can run `.onnx` models fully offline.
- Make `ocrImage()` call that function when the model file is in this folder.

The rest of Shamil (clustering, Arabic/LSD script detection, previews) works without changes.

**Do not** point Shamil at an online OCR website. That would upload your files and break the offline guarantee.
