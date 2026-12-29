#!/bin/bash
# Testbilder: echte Fotos (picsum.photos), 12 MP, mit EXIF-Mini-Bild wie aus einer Kamera.
set -euo pipefail
T="$1"; mkdir -p "$T/roh" "$T/fotos" "$T/formate" "$T/riesig"
[ "$(ls "$T/roh" | wc -l)" -gt 40 ] || seq 10 64 | xargs -P 8 -I{} sh -c "curl -sfL --max-time 60 -o '$T/roh/{}.jpg' https://picsum.photos/id/{}/4000/3000.jpg || rm -f '$T/roh/{}.jpg'"
ls "$T/roh" | wc -l
cat > "$T/mk.swift" <<'S'
import Foundation
import ImageIO
import UniformTypeIdentifiers
let t = URL(fileURLWithPath: CommandLine.arguments[1])
let raw = try! FileManager.default.contentsOfDirectory(at: t.appendingPathComponent("roh"), includingPropertiesForKeys: nil).filter { $0.pathExtension == "jpg" }.sorted { $0.path < $1.path }
func write(_ s: URL, _ d: URL, _ type: UTType, _ q: Double = 0.93, orient: Int = 1) {
    let src = CGImageSourceCreateWithURL(s as CFURL, nil)!
    guard let img = CGImageSourceCreateImageAtIndex(src, 0, nil), let o = CGImageDestinationCreateWithURL(d as CFURL, type.identifier as CFString, 1, nil) else { print("nein", d.lastPathComponent); return }
    CGImageDestinationAddImage(o, img, [kCGImageDestinationLossyCompressionQuality: q, kCGImageDestinationEmbedThumbnail: true, kCGImagePropertyOrientation: orient,
        kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFModel: "Testkamera"],
        kCGImagePropertyExifDictionary: [kCGImagePropertyExifDateTimeOriginal: "2025:07:14 18:32:10", kCGImagePropertyExifFNumber: 2.8, kCGImagePropertyExifExposureTime: 0.004, kCGImagePropertyExifISOSpeedRatings: [200]]] as CFDictionary)
    if !CGImageDestinationFinalize(o) { print("nicht geschrieben", d.lastPathComponent) }
}
for (n, f) in ["2025-05 Gardasee", "2025-07 Sommerurlaub", "2025-09 Wiesn", "2025-12 Weihnachten"].enumerated() {
    let d = t.appendingPathComponent("fotos/" + f); try! FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
    for i in 0..<(n == 0 ? 150 : 24) { autoreleasepool {
        let k = n == 0 ? i : i + n * 9, u = d.appendingPathComponent(String(format: "IMG_%04d.jpg", 1000 + i))
        let first = d.appendingPathComponent(String(format: "IMG_%04d.jpg", 1000 + i % raw.count))
        if i >= raw.count { try! FileManager.default.copyItem(at: first, to: u) } else { write(raw[k % raw.count], u, .jpeg) }
    } }
}
let F = t.appendingPathComponent("formate")
write(raw[1], F.appendingPathComponent("foto.heic"), .heic); write(raw[2], F.appendingPathComponent("foto.png"), .png)
write(raw[3], F.appendingPathComponent("foto.tiff"), .tiff); write(raw[4], F.appendingPathComponent("foto.gif"), .gif); write(raw[5], F.appendingPathComponent("foto.bmp"), .bmp)
for o in 1...8 { write(raw[6], F.appendingPathComponent("gedreht\(o).jpg"), .jpeg, orient: o) }
try! Data("kein Bild".utf8).write(to: F.appendingPathComponent("kaputt.jpg"))
S
swiftc -O "$T/mk.swift" -o "$T/mk" && "$T/mk" "$T"
# Mini-Bild so einbetten, wie es Kameras tun (EXIF IFD1); ImageIO schreibt es bei JPEG nicht dorthin
python3 -m venv "$T/v" && "$T/v/bin/pip" -q install pillow piexif
cat > "$T/mini.py" <<'P'
import sys, glob, io, piexif
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
def f(p):
    im = Image.open(p); im.draft("RGB", (640, 480)); im = im.convert("RGB"); im.thumbnail((160, 120)); b = io.BytesIO(); im.save(b, "JPEG", quality=80)
    e = piexif.load(p); e["1st"] = {piexif.ImageIFD.Compression: 6}; e["thumbnail"] = b.getvalue(); piexif.insert(piexif.dump(e), p)
list(ThreadPoolExecutor(4).map(f, glob.glob(sys.argv[1] + "/fotos/*/*.jpg") + glob.glob(sys.argv[1] + "/formate/gedreht*.jpg")))
P
"$T/v/bin/python" "$T/mini.py" "$T"
S=$(ls "$T"/fotos/*Garda*/*.jpg | head -1)
for i in $(seq 10000); do ln "$S" "$T/riesig/DSC_$i.jpg"; done
du -sh "$T"/fotos; ls -la "$T"/formate | head -30
