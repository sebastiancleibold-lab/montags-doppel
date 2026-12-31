// Testdatei: PSD mit zwei Ebenen und Gesamtbild
const { writePsdUint8Array } = require('../editor/vendor/ag-psd.min.js');
const w = 1200, h = 800;
const rect = (c, x0, y0, x1, y1, d = new Uint8ClampedArray(w * h * 4)) => {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) d.set([...c, 255], (y * w + x) * 4);
  return d;
};
const img = data => ({ width: w, height: h, data });
const blue = [30, 90, 160], yellow = [250, 200, 40];
require('fs').writeFileSync(process.argv[2], writePsdUint8Array({
  width: w, height: h, imageData: img(rect(yellow, 300, 200, 900, 600, rect(blue, 0, 0, w, h))),
  children: [{ name: 'Hintergrund', imageData: img(rect(blue, 0, 0, w, h)) }, { name: 'Fläche', imageData: img(rect(yellow, 300, 200, 900, 600)) }],
}));
