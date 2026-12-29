import AppKit

/// PDF-Seiten als Bild. Die Datei wird nur stellenweise gelesen, auch große PDFs öffnen dadurch schnell.
enum Pdf {
    static let fullPx: CGFloat = 4000        // lange Seite beim Hineinzoomen, bei A4 rund 340 dpi

    static func render(_ u: URL, page n: Int, max side: CGFloat, space: CGColorSpace = Pix.space) -> (image: CGImage, full: CGSize, pages: Int)? {
        IO.simulateRoundTrip()
        guard let d = CGPDFDocument(u as CFURL), d.isUnlocked, let p = d.page(at: n + 1) else { return nil }
        let b = p.getBoxRect(.cropBox)
        guard b.width > 1, b.height > 1 else { return nil }
        let rot = ((Int(p.rotationAngle) % 360) + 360) % 360, turned = rot == 90 || rot == 270
        let w = turned ? b.height : b.width, h = turned ? b.width : b.height
        let s = min(side, fullPx) / max(w, h), f = fullPx / max(w, h)
        guard let c = Pix.context(Int((w * s).rounded(.up)), Int((h * s).rounded(.up)), space) else { return nil }
        c.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        c.fill(CGRect(x: 0, y: 0, width: c.width, height: c.height))
        c.interpolationQuality = .high
        c.scaleBy(x: s, y: s)
        switch rot {
        case 90: c.concatenate(CGAffineTransform(a: 0, b: -1, c: 1, d: 0, tx: 0, ty: b.width))
        case 180: c.concatenate(CGAffineTransform(a: -1, b: 0, c: 0, d: -1, tx: b.width, ty: b.height))
        case 270: c.concatenate(CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: b.height, ty: 0))
        default: break
        }
        c.translateBy(x: -b.minX, y: -b.minY)
        c.clip(to: b)
        c.drawPDFPage(p)
        return c.makeImage().map { ($0, CGSize(width: w * f, height: h * f), d.numberOfPages) }
    }
}
