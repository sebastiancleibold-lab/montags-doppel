import Foundation
import ImageIO

/// Kamera-Rohdaten (NEF, DNG, CR2, ARW …) sind TIFF-Dateien, in denen die Kamera ein fertiges JPEG mitliefert.
/// Es wird gezielt gelesen: 1–3 MB statt 30–60 MB, und ohne die Rohdaten entwickeln zu müssen.
enum RawPreview {
    static let exts: Set<String> = ["nef", "nrw", "dng", "cr2", "arw", "sr2", "pef", "srw", "orf", "rw2", "3fr", "iiq"]
    struct Found { let jpeg: Data; let orientation: Int; let width: Int; let height: Int }

    static func read(_ it: Item) -> Found? {
        guard exts.contains(it.ext), let h = try? FileHandle(forReadingFrom: it.url) else { return nil }
        defer { try? h.close() }
        let r = Reader(h)
        let magic = r.bytes(0, 8)
        guard (magic[0] == 0x49 && magic[1] == 0x49) || (magic[0] == 0x4D && magic[1] == 0x4D) else { return nil }
        r.little = magic[0] == 0x49
        var queue = [r.u32(4)], seen = Set<Int>(), orient = 1, found: [(Int, Int)] = []
        while let o = queue.popLast(), seen.count < 24 {
            guard o > 0, o < Int(it.size), seen.insert(o).inserted else { continue }
            let n = r.u16(o)
            guard n > 0, n < 400 else { continue }
            var jo = 0, jl = 0, so = 0, sl = 0, strips = 0, comp = 0, photo = -1, sub = -1
            for e in 0..<n {
                let p = o + 2 + e * 12, type = r.u16(p + 2), count = r.u32(p + 4)
                let v = type == 3 ? r.u16(p + 8) : r.u32(p + 8)
                switch r.u16(p) {
                case 0x0112: if seen.count == 1, (1...8).contains(v) { orient = v }
                case 0x0201: jo = v
                case 0x0202: jl = v
                case 0x0111: so = v; strips = count
                case 0x0117: sl = v
                case 0x0103: comp = v
                case 0x0106: photo = v
                case 0x00FE: sub = v
                case 0x014A: if count == 1 { queue.append(v) } else { for i in 0..<min(count, 8) { queue.append(r.u32(v + i * 4)) } }
                default: break
                }
            }
            queue.append(r.u32(o + 2 + n * 12))
            if jo > 0, jl > 0 { found.append((jo, jl)) }
            // DNG: Vorschau als einzelner JPEG-Streifen in YCbCr; verlustfreie Rohdaten haben eine andere Kennung
            if strips == 1, comp == 7 || comp == 6, photo == 6, sub != 0 { found.append((so, sl)) }
        }
        for (o, l) in found.sorted(by: { $0.1 > $1.1 }) where l > 20_000 && o + l <= Int(it.size) {
            guard let d = r.data(o, l), d.count == l, d[d.startIndex] == 0xFF, d[d.startIndex + 1] == 0xD8,
                  let s = CGImageSourceCreateWithData(d as CFData, nil),
                  let p = CGImageSourceCopyPropertiesAtIndex(s, 0, nil) as? [CFString: Any],
                  let w = p[kCGImagePropertyPixelWidth] as? Int, let hh = p[kCGImagePropertyPixelHeight] as? Int, max(w, hh) >= 1000 else { continue }
            IO.simulate(d.count)
            // Trägt das JPEG schon eine eigene Drehung, gilt sie
            let own = p[kCGImagePropertyOrientation] as? Int ?? 1
            return Found(jpeg: d, orientation: own != 1 ? own : orient, width: w, height: hh)
        }
        return nil
    }

    /// Liest in 64-KB-Blöcken, damit der Verzeichnisteil mit wenigen Zugriffen auskommt.
    private final class Reader {
        let h: FileHandle
        var little = true
        private var blocks: [Int: [UInt8]] = [:]
        init(_ h: FileHandle) { self.h = h }
        func data(_ o: Int, _ n: Int) -> Data? { try? h.seek(toOffset: UInt64(o)); return try? h.read(upToCount: n) }
        private func at(_ p: Int) -> UInt8 {
            guard p >= 0 else { return 0 }
            let b = p >> 16
            if blocks[b] == nil { blocks[b] = data(b << 16, 1 << 16).map { [UInt8]($0) } ?? [] }
            let x = blocks[b]!, i = p & 0xFFFF
            return i < x.count ? x[i] : 0
        }
        func bytes(_ o: Int, _ n: Int) -> [UInt8] { (o..<o + n).map(at) }
        func u16(_ p: Int) -> Int { little ? Int(at(p)) | Int(at(p + 1)) << 8 : Int(at(p)) << 8 | Int(at(p + 1)) }
        func u32(_ p: Int) -> Int { little ? u16(p) | u16(p + 2) << 16 : u16(p) << 16 | u16(p + 2) }
    }
}
