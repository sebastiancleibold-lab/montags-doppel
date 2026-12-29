import AppKit

/// Verschieben und Löschen. Läuft nacheinander im Hintergrund, überschreibt nie und merkt sich den Rückweg.
final class FileOps {
    struct Step { let from: URL; let to: URL }
    struct Outcome { var done: [Step] = []; var errors: [String] = [] }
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
    static func trash(on v: Volume) -> URL { URL(fileURLWithPath: v.path).appendingPathComponent(trashName) }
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
        let day = DateFormatter(); day.locale = Locale(identifier: "en_US_POSIX"); day.dateFormat = "yyyy-MM-dd"
        let today = day.string(from: Date())
        run(files, { f in
            guard let v = Self.volume(of: f) else { throw CocoaError(.fileNoSuchFile) }
            let force = ProcessInfo.processInfo.environment["DURCHBLICK_EIGENER_PAPIERKORB"]
            if !v.isNetwork, force == nil {
                var t: NSURL?
                if (try? FileManager.default.trashItem(at: f, resultingItemURL: &t)) != nil, let t { return t as URL }
            }
            // Netzlaufwerk ohne Mac-Papierkorb: eigener Ordner auf derselben Freigabe, Herkunft bleibt am Pfad ablesbar
            let root = force.map { URL(fileURLWithPath: $0) } ?? Self.trash(on: v)
            let rel = f.deletingLastPathComponent().path.dropFirst(v.path == "/" ? 0 : v.path.count)
            let d = root.appendingPathComponent(today).appendingPathComponent(String(rel))
            try FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
            let t = Self.free(d.appendingPathComponent(f.lastPathComponent))
            try FileManager.default.moveItem(at: f, to: t)
            return t
        }) { o in if !o.done.isEmpty { self.undoStack.append(o.done) }; done(o) }
    }
    /// Legt die letzte Aktion zurück; Step.to ist danach wieder der alte Platz.
    func undo(_ done: @escaping (Outcome) -> Void) {
        guard let last = undoStack.popLast() else { return }
        let home = Dictionary(last.map { ($0.to.path, $0.from) }, uniquingKeysWith: { a, _ in a })
        run(last.map(\.to), { f in
            let t = Self.free(home[f.path]!)
            try FileManager.default.createDirectory(at: t.deletingLastPathComponent(), withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: f, to: t)
            return t
        }) { o in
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
