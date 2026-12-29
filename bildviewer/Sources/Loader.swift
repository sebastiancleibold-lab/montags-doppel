import AppKit
import ImageIO
import CryptoKit
import UniformTypeIdentifiers

/// Arbeiter, die immer nur das tun, was gerade gebraucht wird: Bei jedem Scrollen oder Blättern
/// wird die Wunschliste komplett ersetzt, Überholtes wird gar nicht erst begonnen.
final class WantedPool {
    struct Job { let key: String; let run: () -> Void }
    private let cond = NSCondition()
    private var jobs: [Job] = []
    private var running = Set<String>()

    init(workers: Int, qos: QualityOfService) {
        for _ in 0..<workers {
            let t = Thread { [unowned self] in self.loop() }
            t.qualityOfService = qos
            t.stackSize = 4 << 20
            t.start()
        }
    }
    func set(_ j: [Job]) {
        cond.lock(); jobs = j; cond.broadcast(); cond.unlock()
    }
    private func loop() {
        while true {
            cond.lock()
            var next: Job?
            while next == nil {
                if let i = jobs.firstIndex(where: { !running.contains($0.key) }) { next = jobs.remove(at: i) } else { cond.wait() }
            }
            running.insert(next!.key)
            cond.unlock()
            autoreleasepool { next!.run() }
            cond.lock(); running.remove(next!.key); cond.broadcast(); cond.unlock()
        }
    }
}

final class Thumb {
    let image: CGImage?      // nil = Datei nicht lesbar
    let sharp: Bool
    init(_ i: CGImage?, sharp: Bool) { image = i; self.sharp = sharp }
}

/// Vorschaubilder: Arbeitsspeicher → Zwischenspeicher auf dem Mac → Kamera-Mini-Bild → ganzes Foto.
final class ThumbStore {
    static let shared = ThumbStore()
    static let px = 512
    private let mem = NSCache<NSString, Thumb>()
    private let pool = WantedPool(workers: 6, qos: .userInitiated)
    let dir: URL
    var onReady: ((Item) -> Void)?

    private init() {
        mem.totalCostLimit = 500 << 20
        let base = ProcessInfo.processInfo.environment["DURCHBLICK_CACHE"].map { URL(fileURLWithPath: $0) }
            ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("de.leibold.durchblick")
        dir = base.appendingPathComponent("thumbs")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        DispatchQueue.global(qos: .background).asyncAfter(deadline: .now() + 20) { self.prune() }
    }
    func forget() { mem.removeAllObjects() }
    func get(_ it: Item) -> Thumb? { mem.object(forKey: it.key as NSString) }

    private func file(_ it: Item) -> URL {
        let h = SHA256.hash(data: Data(it.key.utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
        return dir.appendingPathComponent(String(h.prefix(2))).appendingPathComponent(h + ".jpg")
    }
    /// Umbenannt: fertige Vorschau unter dem neuen Namen weiterverwenden statt neu übers Netz zu lesen.
    func carry(_ old: Item, to new: Item) {
        if let t = get(old) { mem.setObject(t, forKey: new.key as NSString, cost: (t.image.map { $0.bytesPerRow * $0.height } ?? 0) + 100) }
        let a = file(old), b = file(new)
        DispatchQueue.global(qos: .utility).async {
            try? FileManager.default.createDirectory(at: b.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? FileManager.default.copyItem(at: a, to: b)
        }
    }
    private func put(_ it: Item, _ t: Thumb) {
        mem.setObject(t, forKey: it.key as NSString, cost: (t.image.map { $0.bytesPerRow * $0.height } ?? 0) + 100)
        DispatchQueue.main.async { self.onReady?(it) }
    }

    /// visible zuerst grob, dann scharf; danach das, was beim Weiterscrollen kommt.
    func want(visible: [Item], ahead: [Item]) {
        var j: [WantedPool.Job] = []
        for group in [visible, ahead] {
            for it in group where get(it) == nil { j.append(.init(key: it.key) { self.quick(it) }) }
            for it in group where get(it)?.sharp != true { j.append(.init(key: it.key) { self.full(it) }) }
        }
        pool.set(j)
    }
    private func fromDisk(_ it: Item) -> Bool {
        guard let s = CGImageSourceCreateWithURL(file(it) as CFURL, nil),
              let i = CGImageSourceCreateImageAtIndex(s, 0, nil), let r = Pix.render(i) else { return false }
        put(it, Thumb(r, sharp: true))
        return true
    }
    private func quick(_ it: Item) {
        if get(it) != nil || fromDisk(it) { return }
        if it.isJPEG, let d = IO.readHead(it.url, 96 << 10), let i = Pix.embeddedThumb(d) { put(it, Thumb(i, sharp: false)) }
    }
    private func full(_ it: Item) {
        if get(it)?.sharp == true { return }
        if get(it) == nil, fromDisk(it) { return }
        var img: CGImage?
        if it.isPDF { img = Pdf.render(it.url, page: 0, max: CGFloat(Self.px))?.image } else if let r = RawPreview.read(it), let s = CGImageSourceCreateWithData(r.jpeg as CFData, nil), let i = Pix.decode(s, max: Self.px, turn: false) {
            img = Pix.render(i, orientation: r.orientation)
        } else if let s = IO.source(it, whole: it.isJPEG) {
            if !it.isJPEG { img = Pix.decode(s, max: Self.px, always: false) }
            if img == nil || max(img!.width, img!.height) < 240 { img = Pix.decode(s, max: Self.px) ?? img }
        }
        guard let i = img, let r = Pix.render(i) else { put(it, Thumb(get(it)?.image, sharp: true)); return }
        put(it, Thumb(r, sharp: true))
        save(it, r)
    }
    /// Beim Betrachten fällt die Vorschau nebenbei ab, die Datei muss kein zweites Mal übers Netz.
    func adopt(_ it: Item, _ big: CGImage) {
        if it.page > 0 || get(it)?.sharp == true { return }
        let s = min(1, CGFloat(Self.px) / CGFloat(max(big.width, big.height)))
        guard let r = Pix.render(big, scale: s) else { return }
        put(it, Thumb(r, sharp: true))
        save(it, r)
    }
    private func save(_ it: Item, _ img: CGImage) {
        let f = file(it)
        try? FileManager.default.createDirectory(at: f.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = NSMutableData()
        guard let d = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return }
        CGImageDestinationAddImage(d, img, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
        if CGImageDestinationFinalize(d) { try? (data as Data).write(to: f, options: .atomic) }
    }
    /// Zwischenspeicher auf 2 GB halten (rund 60.000 Vorschauen), älteste zuerst weg.
    private func prune() {
        let k: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey, .isRegularFileKey]
        guard let e = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: Array(k)) else { return }
        var all: [(URL, Int, Date)] = [], sum = 0
        for case let u as URL in e {
            guard let v = try? u.resourceValues(forKeys: k), v.isRegularFile == true else { continue }
            all.append((u, v.fileSize ?? 0, v.contentModificationDate ?? .distantPast)); sum += v.fileSize ?? 0
        }
        guard sum > 2 << 30 else { return }
        for (u, s, _) in all.sorted(by: { $0.2 < $1.2 }) {
            try? FileManager.default.removeItem(at: u); sum -= s
            if sum < 3 << 29 { break }
        }
    }
}

final class Picture {
    let image: CGImage
    let full: CGSize       // Originalgröße, bereits gedreht
    let info: String
    let isFull: Bool
    let pages: Int
    init(_ i: CGImage, _ f: CGSize, _ info: String, _ isFull: Bool, pages: Int = 1) { self.pages = pages; image = i; full = f; self.info = info; self.isFull = isFull }
    var cost: Int { image.bytesPerRow * image.height }
}

/// Bilder in Bildschirmgröße, mit Vorausladen der Nachbarn (das „Read ahead“ von ACDSee).
final class PictureStore {
    static let shared = PictureStore()
    private let pool = WantedPool(workers: 3, qos: .userInteractive)
    private let lock = NSLock()
    private var mem: [String: Picture] = [:]
    private var order: [String] = []
    private var used = 0
    private var broken = Set<String>()
    private let limit = min(1_500_000_000, Int(ProcessInfo.processInfo.physicalMemory / 8))
    var onReady: ((Item) -> Void)?
    lazy var maxPx: Int = {
        let m = NSScreen.screens.map { max($0.frame.width, $0.frame.height) * $0.backingScaleFactor }.max() ?? 2560
        return min(5120, max(1280, Int(m)))
    }()
    lazy var space: CGColorSpace = NSScreen.main?.colorSpace?.cgColorSpace ?? Pix.space

    func get(_ it: Item) -> Picture? {
        lock.lock(); defer { lock.unlock() }
        guard let p = mem[it.key] else { return nil }
        if order.last != it.key, let i = order.firstIndex(of: it.key) { order.remove(at: i); order.append(it.key) }
        return p
    }
    func forgetBroken() { lock.lock(); broken.removeAll(); lock.unlock() }
    func isBroken(_ it: Item) -> Bool { lock.lock(); defer { lock.unlock() }; return broken.contains(it.key) }

    private func put(_ it: Item, _ p: Picture?) {
        lock.lock()
        if let p {
            if let old = mem[it.key] { used -= old.cost; order.removeAll { $0 == it.key } }
            mem[it.key] = p; order.append(it.key); used += p.cost
            while used > limit, order.count > 1 {
                let k = order.removeFirst()
                if let o = mem.removeValue(forKey: k) { used -= o.cost }
            }
        } else { broken.insert(it.key) }
        lock.unlock()
        DispatchQueue.main.async { self.onReady?(it) }
    }
    /// Reihenfolge = Dringlichkeit. full: das erste Bild in Originalauflösung (Zoom).
    func want(_ items: [Item], full: Bool = false) {
        _ = maxPx; _ = space
        var j: [WantedPool.Job] = []
        for (n, it) in items.enumerated() {
            let f = full && n == 0
            if let p = get(it), p.isFull || !f { continue }
            j.append(.init(key: it.key) { self.load(it, full: f) })
        }
        pool.set(j)
    }
    private func load(_ it: Item, full: Bool) {
        if let p = get(it), p.isFull || !full { return }
        if it.isPDF {
            guard let r = Pdf.render(it.url, page: it.page, max: full ? Pdf.fullPx : CGFloat(maxPx), space: space) else { put(it, nil); return }
            let n = r.pages == 1 ? "1 Seite" : "Seite \(it.page + 1) von \(r.pages)"
            put(it, Picture(r.image, r.full, n + "   " + ByteCountFormatter.string(fromByteCount: it.size, countStyle: .file),
                            full || CGFloat(maxPx) >= Pdf.fullPx, pages: r.pages))
            ThumbStore.shared.adopt(it, r.image)
            return
        }
        // Rohdaten: das mitgelieferte JPEG der Kamera; nur wenn es deutlich kleiner als das Foto ist, beim Zoomen die Rohdaten selbst
        let raw = RawPreview.read(it)
        let header = raw == nil ? nil : CGImageSourceCreateWithURL(it.url as CFURL, nil)
        var made: CGImage?
        if let raw, let s = CGImageSourceCreateWithData(raw.jpeg as CFData, nil) {
            let hp = header.flatMap { CGImageSourceCopyPropertiesAtIndex($0, 0, nil) as? [CFString: Any] }
            let rawSide = max(hp?[kCGImagePropertyPixelWidth] as? Int ?? 0, hp?[kCGImagePropertyPixelHeight] as? Int ?? 0)
            if !full || max(raw.width, raw.height) * 10 >= rawSide * 9 {
                made = Pix.decode(s, max: full ? 16000 : maxPx, turn: false).flatMap { Pix.render($0, orientation: raw.orientation, space: space) }
            }
        }
        guard let s = made != nil ? header : IO.source(it, whole: !RawPreview.exts.contains(it.ext)),
              let r = made ?? Pix.decode(s, max: full ? 16000 : maxPx).flatMap({ Pix.render($0, space: space) }) else { put(it, nil); return }
        let pr = CGImageSourceCopyPropertiesAtIndex(s, 0, nil) as? [CFString: Any] ?? [:]
        var w = pr[kCGImagePropertyPixelWidth] as? CGFloat ?? CGFloat(r.width)
        var h = pr[kCGImagePropertyPixelHeight] as? CGFloat ?? CGFloat(r.height)
        if (pr[kCGImagePropertyOrientation] as? Int ?? 1) >= 5 { swap(&w, &h) }
        if made != nil {
            // Manche Nikon-Dateien liefern das JPEG schon hochkant, obwohl die Rohdaten quer liegen: Es zählt, was gezeigt wird
            let shown = CGFloat(r.width) / CGFloat(r.height)
            if (w > h) != (shown > 1) { swap(&w, &h) }
            if abs(shown / (w / h) - 1) > 0.03 { if shown > 1 { h = (w / shown).rounded() } else { w = (h * shown).rounded() } }
        }
        put(it, Picture(r, CGSize(width: w, height: h), Self.describe(it, pr, Int(w), Int(h)), full || r.width >= Int(w)))
        ThumbStore.shared.adopt(it, r)
    }
    private static func describe(_ it: Item, _ p: [CFString: Any], _ w: Int, _ h: Int) -> String {
        var parts = ["\(w) × \(h)", ByteCountFormatter.string(fromByteCount: it.size, countStyle: .file)]
        let ex = p[kCGImagePropertyExifDictionary] as? [CFString: Any] ?? [:]
        if let d = ex[kCGImagePropertyExifDateTimeOriginal] as? String, d.count >= 16 {
            let c = Array(d)
            parts.append("\(String(c[8...9])).\(String(c[5...6])).\(String(c[0...3])) \(String(c[11...15]))")
        }
        if let m = (p[kCGImagePropertyTIFFDictionary] as? [CFString: Any])?[kCGImagePropertyTIFFModel] as? String { parts.append(m) }
        if let t = ex[kCGImagePropertyExifExposureTime] as? Double, t > 0 { parts.append(t < 0.5 ? "1/\(Int((1 / t).rounded())) s" : "\(t) s") }
        if let f = ex[kCGImagePropertyExifFNumber] as? Double { parts.append("f/" + String(format: "%g", (f * 10).rounded() / 10)) }
        if let i = (ex[kCGImagePropertyExifISOSpeedRatings] as? [Int])?.first { parts.append("ISO \(i)") }
        return parts.joined(separator: "   ")
    }
}
