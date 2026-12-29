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

# Echte Kameradateien (raw.pixls.us, CC0) und PSD
D="$T/roh/echt"; mkdir -p "$D" "$T/roh-echt"
hole() { # Hersteller Modell Endung Ziel
  [ -s "$D/$4" ] && return
  B="https://raw.pixls.us/data/$1/$2/"
  F=$(curl -sfL --max-time 30 "$B" | grep -oiE "href=\"[^\"]+\.$3\"" | head -1 | cut -d'"' -f2) || true
  echo "$1 $2: ${F:-nichts gefunden}"
  case "$F" in "") return;; http*) U="$F";; /*) U="https://raw.pixls.us$F";; *) U="$B$F";; esac
  curl -sfL --max-time 120 -o "$D/$4.part" "$U" && mv "$D/$4.part" "$D/$4"
}
liste() { curl -sL --max-time 30 "https://raw.pixls.us/data/$1" | grep -oiE 'href="[^"?]+"' | cut -d'"' -f2 | grep -v '^\.\.'; }
if [ ! -s "$D/fertig" ]; then
  curl -s -o /dev/null --max-time 30 -w "raw.pixls.us: HTTP %{http_code}\n" https://raw.pixls.us/data/ || true
  liste "" | grep -iE "nikon|apple" || true
  liste Nikon/ | tr '\n' ' ' | cut -c1-600; echo; liste Apple/ | tr '\n' ' ' | cut -c1-600; echo
  for m in D750 D90 D850 "Z%206" "NIKON%20D750" "NIKON%20Z%206"; do hole Nikon "$m" nef "nikon-$m.nef" & done
  for m in $(liste Apple/ | tr -d / | head -12); do hole Apple "$m" dng "apple-$m.dng" & done
  for n in 61 62; do curl -sfL --max-time 90 -o "$D/beispiel$n.nef" "https://www.samplefiles.org/?dl_id=$n" || echo "Beispiel $n nicht ladbar"; done
  wait; ls "$D"/*.nef >/dev/null 2>&1 && touch "$D/fertig" && echo ok > "$D/fertig"
fi
cp "$D"/*.nef "$D"/*.dng "$T/roh-echt/" 2>/dev/null || true
cat > "$T/psd.swift" <<'S'
import Foundation
import ImageIO
let a = CommandLine.arguments
let s = CGImageSourceCreateWithURL(URL(fileURLWithPath: a[1]) as CFURL, nil)!
let o = CGImageDestinationCreateWithURL(URL(fileURLWithPath: a[2]) as CFURL, "com.adobe.photoshop-image" as CFString, 1, nil)!
CGImageDestinationAddImage(o, CGImageSourceCreateImageAtIndex(s, 0, nil)!, nil)
print("PSD", CGImageDestinationFinalize(o))
S
swiftc "$T/psd.swift" -o "$T/psd" && "$T/psd" "$S" "$T/roh-echt/foto.psd"
# PSD mit Ebenen, geschrieben mit derselben Bibliothek wie im Editor Bildwerk
node "$(dirname "$0")/ebenen-psd.js" "$T/roh-echt/ebenen.psd" || echo "Ebenen-PSD nicht erzeugt"
ls -la "$T/roh-echt"

mkdir -p "$T/pdf"
cat > "$T/pdf.swift" <<'S'
import AppKit
let d = CommandLine.arguments[1], pic = NSImage(contentsOfFile: CommandLine.arguments[2])!
func make(_ n: String, _ pages: Int, _ o: [CFString: Any] = [:]) {
    var b = CGRect(x: 0, y: 0, width: 595, height: 842)
    let c = CGContext(URL(fileURLWithPath: d + "/" + n) as CFURL, mediaBox: &b, o as CFDictionary)!
    for p in 1...pages {
        var land = CGRect(x: 0, y: 0, width: 842, height: 595)
        let box = p == 3 ? land : b
        c.beginPDFPage(p == 3 ? [kCGPDFContextMediaBox: Data(bytes: &land, count: MemoryLayout<CGRect>.size)] as CFDictionary : nil)
        NSGraphicsContext.current = NSGraphicsContext(cgContext: c, flipped: false)
        ("Testseite \(p)" as NSString).draw(at: NSPoint(x: 50, y: box.height - 90), withAttributes: [.font: NSFont.boldSystemFont(ofSize: 34)])
        let t = String(repeating: "Dieser Text prüft, ob kleine Schrift beim Hineinzoomen scharf bleibt. ", count: 12)
        (t as NSString).draw(in: NSRect(x: 50, y: box.height - 260, width: box.width - 100, height: 150), withAttributes: [.font: NSFont.systemFont(ofSize: 11)])
        pic.draw(in: NSRect(x: 50, y: 60, width: 320, height: 240))
        c.endPDFPage()
    }
    c.closePDF()
}
make("drei-seiten.pdf", 3); make("einseitig.pdf", 1); make("gesperrt.pdf", 1, [kCGPDFContextUserPassword: "geheim", kCGPDFContextOwnerPassword: "geheim2"])
S
swiftc "$T/pdf.swift" -o "$T/pdfmk" && "$T/pdfmk" "$T/pdf" "$S"
cp "$S" "$T/pdf/foto.jpg"; ls -la "$T/pdf"
