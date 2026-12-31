import AppKit

/// Verschieben und Löschen. Läuft nacheinander im Hintergrund, überschreibt nie und merkt sich den Rückweg.
final class FileOps {
    struct Step {
        let from: URL; let to: URL
        /// Pfad nach dem Umbenennen eines Ordners from → to
        func apply(_ u: URL) -> URL {
            u.path == from.path ? to : u.path.hasPrefix(from.path + "/") ? URL(fileURLWithPath: to.path + u.path.dropFirst(from.path.count)) : u
        }
    }
    struct Outcome { var done: [Step] = []; var errors: [String] = []; var folders: [Step] = [] }
    static let shared = FileOps()
    static let trashName = "@Durchblick-Papierkorb"     // „@“: taucht weder im Baum noch in Übersichten auf
    let queue = DispatchQueue(label: "ops", qos: .userInitiated)
    private(set) var pending = 0                         // nur auf dem Hauptthread
    private var undoStack: [[Step]] = []
    var canUndo: Bool { !undoStack.isEmpty }
    var onProgress: ((Int, Int) -> Void)?

    static func free(_ u: URL) -> URL {
        let fm = FileManager.default
        guard fm.fileExists(atPath: u.path) else { return u }
        let base = u.deletingPathExtension().lastPathComponent, ext = u.pathExtension, d = u.deletingLastPathComponent()
        var n = 2
        while true {
            let c = d.appendingPathComponent("\(base) (\(n))" + (ext.isEmpty ? "" : "." + ext))
            if !fm.fileExists(atPath: c.path) { return c }
            n += 1
        }
    }
    static func volume(of u: URL) -> Volume? {
        FS.volumes().filter { $0.path == "/" || u.path == $0.path || u.path.hasPrefix($0.path + "/") }.max { $0.path.count < $1.path.count }
    }
    /// Nur für den Selbsttest: Papierkorb an anderem Ort erzwingen.
    static let forced = ProcessInfo.processInfo.environment["DURCHBLICK_EIGENER_PAPIERKORB"].map { URL(fileURLWithPath: $0).appendingPathComponent(trashName) }
    static func trash(on v: Volume) -> URL { (v.path == "/" ? forced : nil) ?? URL(fileURLWithPath: v.path).appendingPathComponent(trashName) }
    private static func stamp(_ d: Date) -> String {
        let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"
        return f.string(from: d)
    }

    struct Bin { let volume: Volume; let url: URL; var files = 0; var bytes: Int64 = 0; var oldFiles = 0; var oldBytes: Int64 = 0; var oldDays: [URL] = [] }
    /// Papierkörbe aller verbundenen Laufwerke; „alt“ heißt vor mindestens 30 Tagen gelöscht.
    static func bins() -> [Bin] {
        let limit = stamp(Date().addingTimeInterval(-30 * 86400)), k: Set<URLResourceKey> = [.fileSizeKey, .isRegularFileKey]
        return FS.volumes().compactMap { v in
            var b = Bin(volume: v, url: trash(on: v))
            guard let days = try? FileManager.default.contentsOfDirectory(at: b.url, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]) else { return nil }
            for d in days {
                let n = d.lastPathComponent
                let old = n.count == 10 && n.first!.isNumber && n <= limit
                if old { b.oldDays.append(d) }
                guard let e = FileManager.default.enumerator(at: d, includingPropertiesForKeys: Array(k), options: [.skipsHiddenFiles]) else { continue }
                for case let u as URL in e {
                    guard let r = try? u.resourceValues(forKeys: k), r.isRegularFile == true else { continue }
                    let s = Int64(r.fileSize ?? 0)
                    b.files += 1; b.bytes += s
                    if old { b.oldFiles += 1; b.oldBytes += s }
                }
            }
            return b
        }
    }
    /// Endgültig. Nur nach Rückfrage aufrufen, und nur für Ordner innerhalb eines Durchblick-Papierkorbs.
    func destroy(_ dirs: [URL], _ done: @escaping ([String]) -> Void) {
        pending += 1
        queue.async {
            var errors: [String] = []
            for d in dirs where Self.isInTrash(d) {
                do { try FileManager.default.removeItem(at: d) } catch { errors.append(error.localizedDescription) }
            }
            DispatchQueue.main.async { self.pending -= 1; done(errors) }
        }
    }
    /// Alter Platz einer Datei im Papierkorb: …/@Durchblick-Papierkorb/<Datum>/<alter Pfad>
    private static func origin(_ f: URL) -> URL? {
        let c = f.pathComponents
        guard let i = c.firstIndex(of: trashName), c.count > i + 2, let v = volume(of: f) else { return nil }
        return c[(i + 2)...].reduce(URL(fileURLWithPath: v.path)) { $0.appendingPathComponent($1) }
    }
    func restore(_ files: [URL], _ done: @escaping (Outcome) -> Void) {
        run(files, { f in
            guard let o = Self.origin(f) else { throw CocoaError(.fileNoSuchFile) }
            try FileManager.default.createDirectory(at: o.deletingLastPathComponent(), withIntermediateDirectories: true)
            let t = Self.free(o)
            try FileManager.default.moveItem(at: f, to: t)
            return t
        }) { o in if !o.done.isEmpty { self.undoStack.append(o.done) }; done(o) }
    }
    static func isInTrash(_ u: URL) -> Bool { u.pathComponents.contains(trashName) }

    private func run(_ files: [URL], _ one: @escaping (URL) throws -> URL, _ done: @escaping (Outcome) -> Void) {
        pending += 1
        queue.async {
            var o = Outcome()
            for (i, f) in files.enumerated() {
                do { o.done.append(Step(from: f, to: try one(f))) } catch { o.errors.append("\(f.lastPathComponent): \(error.localizedDescription)") }
                if i % 5 == 4 { DispatchQueue.main.async { self.onProgress?(i + 1, files.count) } }
            }
            DispatchQueue.main.async { self.pending -= 1; done(o) }
        }
    }
    func move(_ files: [URL], to dir: URL, _ done: @escaping (Outcome) -> Void) {
        run(files, { f in
            let t = Self.free(dir.appendingPathComponent(f.lastPathComponent))
            try FileManager.default.moveItem(at: f, to: t)
            return t
        }) { o in if !o.done.isEmpty { self.undoStack.append(o.done) }; done(o) }
    }
    func delete(_ files: [URL], _ done: @escaping (Outcome) -> Void) {
        let today = Self.stamp(Date())
        run(files, { f in
            guard let v = Self.volume(of: f) else { throw CocoaError(.fileNoSuchFile) }
            if !v.isNetwork, Self.forced == nil {
                var t: NSURL?
                if (try? FileManager.default.trashItem(at: f, resultingItemURL: &t)) != nil, let t { return t as URL }
            }
            // Netzlaufwerk ohne Mac-Papierkorb: eigener Ordner auf derselben Freigabe, Herkunft bleibt am Pfad ablesbar
            let root = Self.trash(on: v)
            let rel = f.deletingLastPathComponent().path.dropFirst(v.path == "/" ? 0 : v.path.count)
            let d = root.appendingPathComponent(today).appendingPathComponent(String(rel))
            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
            let t = Self.free(d.appendingPathComponent(f.lastPathComponent))
            try FileManager.default.moveItem(at: f, to: t)
            return t
        }) { o in if !o.done.isEmpty { self.undoStack.append(o.done) }; done(o) }
    }
    /// Benennt um oder legt zurück, ohne je zu überschreiben. Tauschen Namen innerhalb der Gruppe
    /// untereinander (1→2, 2→3) oder ändert sich nur Groß/Klein, geht es über Zwischennamen.
    private static func relocate(_ pairs: [Step]) -> Outcome {
        let fm = FileManager.default
        var o = Outcome()
        func fail(_ s: Step, _ e: Error) { o.errors.append("\(s.from.lastPathComponent): \(e.localizedDescription)") }
        let from = Set(pairs.map { $0.from.path.lowercased() })
        let swap = pairs.contains { from.contains($0.to.path.lowercased()) }
        var work = pairs.map { ($0, $0.from) }           // (Auftrag, wo die Datei gerade liegt)
        if swap {
            work = work.compactMap { s, at in
                let tmp = at.deletingLastPathComponent().appendingPathComponent("wird umbenannt " + UUID().uuidString.prefix(8) + " " + at.lastPathComponent)
                do { try fm.moveItem(at: at, to: tmp); return (s, tmp) } catch { fail(s, error); return nil }
            }
        }
        for (s, at) in work {
            do {
                try fm.createDirectory(at: s.to.deletingLastPathComponent(), withIntermediateDirectories: true)
                let t = free(s.to)
                try fm.moveItem(at: at, to: t)
                o.done.append(Step(from: s.from, to: t))
                var d: ObjCBool = false
                if fm.fileExists(atPath: t.path, isDirectory: &d), d.boolValue { o.folders.append(o.done.last!) }
            } catch {
                fail(s, error)
                if swap { try? fm.moveItem(at: at, to: free(s.from)) }
            }
        }
        return o
    }
    private func relocate(_ p: [Step], _ done: @escaping (Outcome) -> Void) {
        pending += 1
        queue.async {
            let o = Self.relocate(p)
            DispatchQueue.main.async {
                self.pending -= 1
                // Frühere Aktionen in einem umbenannten Ordner liegen jetzt unter neuem Pfad
                for f in o.folders { self.undoStack = self.undoStack.map { $0.map { Step(from: f.apply($0.from), to: f.apply($0.to)) } } }
                done(o)
            }
        }
    }
    func rename(_ p: [Step], _ done: @escaping (Outcome) -> Void) {
        relocate(p) { o in if !o.done.isEmpty { self.undoStack.append(o.done) }; done(o) }
    }
    /// Legt die letzte Aktion zurück; Step.to ist danach wieder der alte Platz.
    func undo(_ done: @escaping (Outcome) -> Void) {
        guard let last = undoStack.popLast() else { return }
        relocate(last.map { Step(from: $0.to, to: $0.from) }) { o in
            let ok = Set(o.done.map(\.from.path)), rest = last.filter { !ok.contains($0.to.path) }
            if !rest.isEmpty { self.undoStack.append(rest) }
            done(o)
        }
    }
}

/// Zielordner mit festen Ziffern: ein Ordner behält seine Nummer, damit „V, 2“ immer dasselbe tut.
enum Targets {
    private static let d = UserDefaults.standard
    static var all: [String] { d.stringArray(forKey: "targets") ?? [] }
    static func follow(_ change: (URL) -> URL) { d.set(all.map { change(URL(fileURLWithPath: $0)).path }, forKey: "targets") }
    static func drop(_ u: URL) { d.set(all.filter { $0 != u.path }, forKey: "targets") }
    static func use(_ u: URL) {
        var a = all, t = d.dictionary(forKey: "targetTimes") as? [String: Double] ?? [:]
        if !a.contains(u.path) {
            if a.count < 9 { a.append(u.path) } else {
                let i = a.indices.min { (t[a[$0]] ?? 0) < (t[a[$1]] ?? 0) }!
                t[a[i]] = nil; a[i] = u.path
            }
        }
        t[u.path] = Date().timeIntervalSince1970
        d.set(a, forKey: "targets"); d.set(t, forKey: "targetTimes")
    }
}

/// Kleines Fenster „Verschieben nach“: Ziffer drücken oder anklicken.
final class MovePicker: NSView {
    private let rows: [(String, String, String)]     // Taste, Name, Lage
    private let current: String
    private let paths: [String]
    var onPick: ((URL?) -> Void)?                    // nil = anderer Ordner
    var onCancel: (() -> Void)?
    private var hot = 0

    init(title: String, paths: [String], current: String) {
        self.paths = paths; self.current = current; self.title = title
        rows = paths.enumerated().map { i, p in
            ("\(i + 1)", (p as NSString).lastPathComponent + (p == current ? "  (dieser Ordner)" : ""), ((p as NSString).deletingLastPathComponent as NSString).lastPathComponent)
        } + [("0", "Anderer Ordner …", "")]
        super.init(frame: NSRect(x: 0, y: 0, width: 440, height: CGFloat(rows.count) * 34 + 66))
        wantsLayer = true
        shadow = NSShadow()
        layer?.shadowOpacity = 0.4; layer?.shadowRadius = 24
        hot = paths.first == current ? min(1, rows.count - 1) : 0
    }
    private let title: String
    required init?(coder: NSCoder) { fatalError() }
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    private func row(_ i: Int) -> NSRect { NSRect(x: 10, y: 52 + CGFloat(i) * 34, width: bounds.width - 20, height: 32) }

    override func draw(_ r: NSRect) {
        NSColor.windowBackgroundColor.setFill()
        let b = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 12, yRadius: 12)
        b.fill(); NSColor.separatorColor.setStroke(); b.stroke()
        (title as NSString).draw(at: NSPoint(x: 20, y: 18), withAttributes: [.font: NSFont.boldSystemFont(ofSize: 15), .foregroundColor: NSColor.labelColor])
        let cut = NSMutableParagraphStyle(); cut.lineBreakMode = .byTruncatingMiddle
        let right = NSMutableParagraphStyle(); right.lineBreakMode = .byTruncatingMiddle; right.alignment = .right
        for (i, x) in rows.enumerated() {
            let q = row(i), on = i == hot, off = i < paths.count && paths[i] == current
            if on { NSColor.controlAccentColor.setFill(); NSBezierPath(roundedRect: q, xRadius: 7, yRadius: 7).fill() }
            let c: NSColor = on ? .alternateSelectedControlTextColor : off ? .tertiaryLabelColor : .labelColor
            (x.0 as NSString).draw(at: NSPoint(x: q.minX + 12, y: q.minY + 7), withAttributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: 14, weight: .bold), .foregroundColor: c])
            (x.1 as NSString).draw(in: NSRect(x: q.minX + 40, y: q.minY + 7, width: 240, height: 20), withAttributes: [.font: NSFont.systemFont(ofSize: 14), .foregroundColor: c, .paragraphStyle: cut])
            (x.2 as NSString).draw(in: NSRect(x: q.maxX - 135, y: q.minY + 8, width: 125, height: 18), withAttributes: [.font: NSFont.systemFont(ofSize: 12), .foregroundColor: on ? c : NSColor.secondaryLabelColor, .paragraphStyle: right])
        }
    }
    private func take(_ i: Int) {
        if i == paths.count { onPick?(nil) } else if paths.indices.contains(i), paths[i] != current { onPick?(URL(fileURLWithPath: paths[i])) } else { NSSound.beep() }
    }
    override func mouseDown(with e: NSEvent) {
        let p = convert(e.locationInWindow, from: nil)
        if let i = rows.indices.first(where: { row($0).contains(p) }) { take(i) }
    }
    override func keyDown(with e: NSEvent) {
        switch e.keyCode {
        case 53: onCancel?()
        case 125: hot = min(rows.count - 1, hot + 1); needsDisplay = true
        case 126: hot = max(0, hot - 1); needsDisplay = true
        case 36, 76: take(hot)
        default: if let n = Int(e.charactersIgnoringModifiers ?? "") { take(n == 0 ? paths.count : n - 1) } else { NSSound.beep() }
        }
    }
}
