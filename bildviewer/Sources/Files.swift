import AppKit
import ImageIO
import CryptoKit

/// Ein Eintrag (Bild oder Ordner) aus einem Verzeichnis.
final class Item {
    let url: URL
    let name: String
    let isDir: Bool
    let size: Int64
    let mtime: Date
    /// Eindeutig je Dateistand: ändert sich die Datei, gilt die alte Vorschau nicht mehr.
    let key: String
    var index = 0

    let page: Int                       // nur PDF, ab 0
    private var pages: [Int: Item] = [:]
    /// Dieselbe Datei, andere Seite (nur Hauptthread)
    func at(_ p: Int) -> Item {
        if p == page { return self }
        if let i = pages[p] { return i }
        let i = Item(url: url, isDir: false, size: size, mtime: mtime, page: p)
        pages[p] = i
        return i
    }
    var isPDF: Bool { ext == "pdf" }

    init(url: URL, isDir: Bool, size: Int64, mtime: Date, page: Int = 0) {
        self.page = page
        self.url = url
        self.name = url.lastPathComponent
        self.isDir = isDir
        self.size = size
        self.mtime = mtime
        self.key = "\(url.path)|\(size)|\(Int(mtime.timeIntervalSince1970))" + (page > 0 ? "|\(page)" : "")
    }
    var ext: String { url.pathExtension.lowercased() }
    var isJPEG: Bool { ["jpg", "jpeg", "jpe", "jfif"].contains(ext) }
}

struct Listing {
    var dirs: [Item] = []
    var images: [Item] = []
}

enum SortMode: Int { case name = 0, dateNew, dateOld, size }

struct Volume {
    let path: String
    let source: String   // z. B. //sebastian@NAS/Medien
    let isNetwork: Bool
}

enum FS {
    static let imageExts: Set<String> = [
        "jpg", "jpeg", "jpe", "jfif", "png", "gif", "bmp", "tif", "tiff", "heic", "heif", "hif", "avif", "webp",
        "psd", "tga", "ico", "icns", "jp2", "j2k", "dng", "cr2", "cr3", "crw", "nef", "nrw", "arw", "sr2", "srf",
        "orf", "rw2", "raf", "pef", "srw", "raw", "3fr", "iiq", "exr", "hdr", "pdf",
    ]
    static let packageExts: Set<String> = [
        "app", "photoslibrary", "photolibrary", "aplibrary", "bundle", "framework", "pkg", "lrdata", "lrlibrary",
        "imovielibrary", "fcpbundle", "musiclibrary", "tvlibrary", "theater", "sparsebundle",
    ]
    private static let keys: [URLResourceKey] = [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey]

    /// Liest einen Ordner in einem Rutsch (Attribute kommen gebündelt mit, wichtig für Netzlaufwerke).
    static func list(_ dir: URL, dirsOnly: Bool = false) throws -> Listing {
        IO.simulateRoundTrip()
        let urls = try FileManager.default.contentsOfDirectory(
            at: dir, includingPropertiesForKeys: dirsOnly ? [.isDirectoryKey] : keys, options: [.skipsHiddenFiles])
        var out = Listing()
        for u in urls {
            // @Recycle, @Recently-Snapshot, @eaDir: Systemordner der QNAP
            if u.lastPathComponent.hasPrefix("@") { continue }
            let isImageName = imageExts.contains(u.pathExtension.lowercased())
            guard let v = try? u.resourceValues(forKeys: dirsOnly ? [.isDirectoryKey] : Set(keys)) else { continue }
            if v.isDirectory == true {
                if packageExts.contains(u.pathExtension.lowercased()) { continue }
                out.dirs.append(Item(url: u, isDir: true, size: 0, mtime: v.contentModificationDate ?? .distantPast))
            } else if isImageName && !dirsOnly {
                out.images.append(Item(url: u, isDir: false, size: Int64(v.fileSize ?? 0),
                                       mtime: v.contentModificationDate ?? .distantPast))
            }
        }
        sort(&out.dirs, .name)
        return out
    }

    static func sort(_ a: inout [Item], _ mode: SortMode) {
        switch mode {
        case .name: a.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        case .dateNew: a.sort { $0.mtime > $1.mtime }
        case .dateOld: a.sort { $0.mtime < $1.mtime }
        case .size: a.sort { $0.size > $1.size }
        }
    }

    /// Eingehängte Laufwerke; MNT_NOWAIT, damit ein schlafendes NAS die App nicht blockiert.
    static func volumes() -> [Volume] {
        let n = getfsstat(nil, 0, MNT_NOWAIT)
        guard n > 0 else { return [] }
        var buf = Array<statfs>(repeating: statfs(), count: Int(n) + 4)
        let got = getfsstat(&buf, Int32(buf.count * MemoryLayout<statfs>.stride), MNT_NOWAIT)
        var out: [Volume] = []
        for i in 0..<max(0, Int(got)) {
            var s = buf[i]
            let on = cString(&s.f_mntonname), from = cString(&s.f_mntfromname)
            let hidden = s.f_flags & UInt32(MNT_DONTBROWSE) != 0
            if on == "/" || (on.hasPrefix("/Volumes/") && !hidden) {
                out.append(Volume(path: on, source: from, isNetwork: s.f_flags & UInt32(MNT_LOCAL) == 0))
            }
        }
        return out
    }
    private static func cString<T>(_ t: inout T) -> String {
        withUnsafePointer(to: &t) {
            $0.withMemoryRebound(to: CChar.self, capacity: MemoryLayout<T>.size) { String(cString: $0) }
        }
    }

    /// Nächster/voriger Ordner mit Bildern in Baumreihenfolge, bleibt innerhalb des Laufwerks
    /// und, falls angegeben, unterhalb von `within` (dieser Ordner selbst zählt nicht mit).
    static func neighbour(of start: URL, forward: Bool, within: URL? = nil, cancelled: () -> Bool) -> (URL, Listing)? {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        func isTop(_ u: URL) -> Bool {
            let p = u.path
            return p == within?.path || p == "/" || p == home || u.deletingLastPathComponent().path == "/Volumes"
        }
        func subs(_ u: URL) -> [URL] { ((try? list(u, dirsOnly: true))?.dirs ?? []).map(\.url) }
        func sibling(_ u: URL, _ d: Int) -> URL? {
            if isTop(u) { return nil }
            let s = subs(u.deletingLastPathComponent())
            guard let i = s.firstIndex(where: { $0.lastPathComponent == u.lastPathComponent }),
                  s.indices.contains(i + d) else { return nil }
            return s[i + d]
        }
        var cur = start
        for _ in 0..<2000 {
            if cancelled() { return nil }
            if forward {
                if let c = subs(cur).first { cur = c } else {
                    while true {
                        if let s = sibling(cur, 1) { cur = s; break }
                        if isTop(cur) { return nil }
                        cur = cur.deletingLastPathComponent()
                    }
                }
            } else {
                if let s = sibling(cur, -1) {
                    cur = s
                    while let c = subs(cur).last { cur = c }
                } else {
                    if isTop(cur) { return nil }
                    cur = cur.deletingLastPathComponent()
                    if cur.path == within?.path { return nil }
                }
            }
            if let l = try? list(cur), !l.images.isEmpty { return (cur, l) }
        }
        return nil
    }
}

/// Dateizugriff an einer Stelle; für Messungen lässt sich ein langsames Netzlaufwerk nachstellen.
enum IO {
    private static let env = ProcessInfo.processInfo.environment
    static let simMBps = Double(env["DURCHBLICK_SIM_MBPS"] ?? "") ?? 0
    static let simLatency = (Double(env["DURCHBLICK_SIM_MS"] ?? "") ?? 0) / 1000
    private static let lock = NSLock()
    private static var lineFree = Date.distantPast

    static func simulateRoundTrip() { if simLatency > 0 { Thread.sleep(forTimeInterval: simLatency) } }
    static func simulate(_ bytes: Int) {
        guard simMBps > 0 else { return }
        lock.lock()
        let start = max(lineFree, Date())
        lineFree = start.addingTimeInterval(Double(bytes) / (simMBps * 1e6))
        let until = lineFree
        lock.unlock()
        Thread.sleep(until: until.addingTimeInterval(simLatency * 3))   // öffnen, lesen, schließen
    }
    static func readAll(_ u: URL) -> Data? {
        guard let d = try? Data(contentsOf: u) else { return nil }
        simulate(d.count)
        return d
    }
    static func readHead(_ u: URL, _ n: Int) -> Data? {
        guard let h = try? FileHandle(forReadingFrom: u) else { return nil }
        defer { try? h.close() }
        guard let d = try? h.read(upToCount: n) else { return nil }
        simulate(d.count)
        return d
    }
    /// JPEG komplett in den Speicher (ein Lesezugriff); Rohdaten u. Ä. liest ImageIO nur stellenweise.
    static func source(_ it: Item, whole: Bool) -> CGImageSource? {
        if it.size < 150_000_000 && (whole || simMBps > 0) {
            guard let d = readAll(it.url) else { return nil }
            return CGImageSourceCreateWithData(d as CFData, nil)
        }
        return CGImageSourceCreateWithURL(it.url as CFURL, nil)
    }
}

enum Pix {
    static let space = CGColorSpace(name: CGColorSpace.sRGB)!

    static func context(_ w: Int, _ h: Int, _ cs: CGColorSpace = space) -> CGContext? {
        CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: cs,
                  bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)
    }
    /// Zeichnet mit EXIF-Drehung in ein Format, das die Grafikkarte ohne Umrechnen übernimmt.
    static func render(_ img: CGImage, orientation o: Int = 1, scale: CGFloat = 1, crop: CGRect? = nil,
                       space cs: CGColorSpace = space) -> CGImage? {
        guard let img = crop.flatMap({ img.cropping(to: $0) }) ?? (crop == nil ? img : nil) else { return nil }
        let w = max(1, (CGFloat(img.width) * scale).rounded()), h = max(1, (CGFloat(img.height) * scale).rounded())
        let turned = o >= 5
        guard let c = context(Int(turned ? h : w), Int(turned ? w : h), cs) else { return nil }
        c.interpolationQuality = scale == 1 ? .none : .high
        switch o {
        case 2: c.concatenate(CGAffineTransform(a: -1, b: 0, c: 0, d: 1, tx: w, ty: 0))
        case 3: c.concatenate(CGAffineTransform(a: -1, b: 0, c: 0, d: -1, tx: w, ty: h))
        case 4: c.concatenate(CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: 0, ty: h))
        case 5: c.concatenate(CGAffineTransform(a: 0, b: -1, c: -1, d: 0, tx: h, ty: w))
        case 6: c.concatenate(CGAffineTransform(a: 0, b: -1, c: 1, d: 0, tx: 0, ty: w))
        case 7: c.concatenate(CGAffineTransform(a: 0, b: 1, c: 1, d: 0, tx: 0, ty: 0))
        case 8: c.concatenate(CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: h, ty: 0))
        default: break
        }
        c.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        return c.makeImage()
    }

    static func decode(_ src: CGImageSource, max: Int, always: Bool = true, turn: Bool = true) -> CGImage? {
        let o: [CFString: Any] = [
            (always ? kCGImageSourceCreateThumbnailFromImageAlways : kCGImageSourceCreateThumbnailFromImageIfAbsent): true,
            kCGImageSourceCreateThumbnailWithTransform: turn,
            kCGImageSourceThumbnailMaxPixelSize: max,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        return CGImageSourceCreateThumbnailAtIndex(src, 0, o as CFDictionary)
    }

    /// Holt das von der Kamera eingebettete Mini-Bild aus dem Dateianfang, ohne das Foto zu lesen.
    static func embeddedThumb(_ d: Data) -> CGImage? {
        let b = [UInt8](d), n = b.count
        guard n > 20, b[0] == 0xFF, b[1] == 0xD8 else { return nil }
        var i = 2, orient = 1, thumb: Range<Int>?, w = 0, h = 0
        while i + 9 < n, b[i] == 0xFF {
            let m = b[i + 1]
            if m == 0xFF { i += 1; continue }
            let len = Int(b[i + 2]) << 8 | Int(b[i + 3])
            if len < 2 || m == 0xDA { break }
            if m == 0xE1, thumb == nil, i + 18 < n, b[i + 4] == 0x45, b[i + 5] == 0x78, b[i + 6] == 0x69, b[i + 7] == 0x66 {
                let t = i + 10, little = b[t] == 0x49
                func u16(_ p: Int) -> Int {
                    guard p >= 0, p + 1 < n else { return 0 }
                    return little ? Int(b[p]) | Int(b[p + 1]) << 8 : Int(b[p]) << 8 | Int(b[p + 1])
                }
                func u32(_ p: Int) -> Int { little ? u16(p) | u16(p + 2) << 16 : u16(p) << 16 | u16(p + 2) }
                let ifd0 = t + u32(t + 4), c0 = u16(ifd0)
                if c0 < 500 {
                    for e in 0..<c0 where u16(ifd0 + 2 + e * 12) == 0x0112 { orient = u16(ifd0 + 2 + e * 12 + 8) }
                    let next = u32(ifd0 + 2 + c0 * 12)
                    if next > 0 {
                        let ifd1 = t + next, c1 = u16(ifd1)
                        var off = 0, l = 0
                        if c1 < 500 {
                            for e in 0..<c1 {
                                let p = ifd1 + 2 + e * 12
                                if u16(p) == 0x0201 { off = u32(p + 8) }
                                if u16(p) == 0x0202 { l = u32(p + 8) }
                            }
                        }
                        if off > 0, l > 100, t + off + l <= n { thumb = (t + off)..<(t + off + l) }
                    }
                }
            }
            if (0xC0...0xCF).contains(m), m != 0xC4, m != 0xC8, m != 0xCC {
                h = Int(b[i + 5]) << 8 | Int(b[i + 6]); w = Int(b[i + 7]) << 8 | Int(b[i + 8])
                break
            }
            i += 2 + len
        }
        guard let r = thumb, let s = CGImageSourceCreateWithData(Data(b[r]) as CFData, nil),
              let img = CGImageSourceCreateImageAtIndex(s, 0, nil) else { return nil }
        // Kameras füllen das 4:3-Mini-Bild oft mit schwarzen Balken auf: wegschneiden
        var crop: CGRect?
        let tw = CGFloat(img.width), th = CGFloat(img.height)
        if w > 0, h > 0 {
            let want = CGFloat(w) / CGFloat(h), have = tw / th
            if want / have > 1.03 {
                let nh = tw / want; crop = CGRect(x: 0, y: (th - nh) / 2, width: tw, height: nh).insetBy(dx: 0, dy: 1)
            } else if have / want > 1.03 {
                let nw = th * want; crop = CGRect(x: (tw - nw) / 2, y: 0, width: nw, height: th).insetBy(dx: 1, dy: 0)
            }
        }
        return render(img, orientation: (1...8).contains(orient) ? orient : 1, crop: crop)
    }
}
