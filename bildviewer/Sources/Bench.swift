import AppKit
import ImageIO
import CryptoKit

/// Selbsttest: bedient die echte Oberfläche, misst Zeiten und macht Bildschirmfotos.
/// Aufruf: Durchblick --messen <Bilderordner> <Ausgabeordner>
final class Bench {
    private let m: MainController, dir: URL, out: URL
    private var log: [String] = []
    init(_ m: MainController, _ d: String, _ o: String) { self.m = m; dir = URL(fileURLWithPath: d); out = URL(fileURLWithPath: o) }

    func start() { Thread { self.watch() }.start(); Thread { self.run() }.start() }
    /// Steht die Oberfläche länger als 10 s, wird festgehalten, woran.
    private func watch() {
        while true {
            let s = DispatchSemaphore(value: 0)
            DispatchQueue.main.async { s.signal() }
            if s.wait(timeout: .now() + 10) == .timedOut {
                print("FEHLER  Oberfläche hängt")
                let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/bin/sample")
                p.arguments = ["\(getpid())", "2", "-mayDie", "-file", out.appendingPathComponent("haenger.txt").path]
                try? p.run(); p.waitUntilExit(); exit(3)
            }
            sleep(2)
        }
    }
    private func ui<T>(_ f: () -> T) -> T { DispatchQueue.main.sync(execute: f) }
    private func now() -> Double { CFAbsoluteTimeGetCurrent() * 1000 }
    private func wait(_ what: String, _ f: () -> Bool) -> Double {
        let t = now()
        while !ui(f) { usleep(1000); if now() - t > 30000 { say("ZEITÜBERSCHREITUNG: \(what) | \(ui { "\(m.folder.lastPathComponent), \(m.grid.items.count) Einträge, \(m.grid.chosen.count) gewählt, Baum: " + m.tree.roots.map(\.title).joined(separator: ", ") }) | Papierkörbe: \(FileOps.bins().map { "\($0.volume.path) \($0.files)" })"); shot("zeit"); exit(2) } }
        return now() - t
    }
    private func say(_ s: String) { print(s); fflush(stdout); log.append(s) }
    private func shot(_ n: String) {
        usleep(400_000)
        let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        p.arguments = ["-x", out.appendingPathComponent(n + ".png").path]
        try? p.run(); p.waitUntilExit()
    }
    /// Taste wie von der Tastatur an den offenen Dialog; er muss sich davon schließen.
    private func sheetKey(_ code: UInt16, _ ch: String, _ what: String) {
        _ = wait("Dialog für \(what)") { m.window.attachedSheet != nil }
        usleep(500_000)
        ui {
            let w = m.window.attachedSheet!
            NSApp.sendEvent(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: w.windowNumber,
                                             context: nil, characters: ch, charactersIgnoringModifiers: ch, isARepeat: false, keyCode: code)!)
        }
        let t = now()
        while ui({ m.window.attachedSheet != nil }), now() - t < 3000 { usleep(20_000) }
        let ok = ui { m.window.attachedSheet == nil }
        check(what, ok)
        if !ok { ui { m.window.endSheet(m.window.attachedSheet!, returnCode: .cancel) } }
    }
    private func stat(_ n: String, _ a: [Double]) {
        let s = a.sorted()
        say(String(format: "%@: Median %.1f ms, 95%% %.1f ms, max %.1f ms (n=%d)", n, s[s.count / 2], s[min(s.count - 1, Int(Double(s.count) * 0.95))], s.last!, s.count))
    }
    private func key(_ code: UInt16, _ ch: String, _ f: NSEvent.ModifierFlags = []) {
        ui {
            let e = NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: f, timestamp: 0, windowNumber: m.window.windowNumber,
                                     context: nil, characters: ch, charactersIgnoringModifiers: ch, isARepeat: false, keyCode: code)!
            m.window.firstResponder?.keyDown(with: e)
        }
    }
    /// Mittlere Abweichung zweier Bilder auf 16×16 Punkten (0–255)
    static func difference(_ a: CGImage, _ b: CGImage) -> Double {
        func grey(_ i: CGImage) -> [UInt8] {
            var p = [UInt8](repeating: 0, count: 256)
            let c = CGContext(data: &p, width: 16, height: 16, bitsPerComponent: 8, bytesPerRow: 16, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
            c.interpolationQuality = .high; c.draw(i, in: CGRect(x: 0, y: 0, width: 16, height: 16)); c.flush()
            return p
        }
        let x = grey(a), y = grey(b)
        return abs(Double(a.width) / Double(a.height) - Double(b.width) / Double(b.height)) > 0.1 ? 255 : zip(x, y).reduce(0) { $0 + abs(Double($1.0) - Double($1.1)) } / 256
    }
    private func check(_ n: String, _ ok: Bool) { say((ok ? "OK      " : "FEHLER  ") + n) }

    // MARK: Verschieben und Löschen

    private func sums(_ d: URL) -> [String: String] {
        var o: [String: String] = [:]
        for u in (try? FileManager.default.contentsOfDirectory(at: d, includingPropertiesForKeys: nil)) ?? [] where u.pathExtension == "jpg" {
            o[u.lastPathComponent] = (try? Data(contentsOf: u)).map { SHA256.hash(data: $0).description }
        }
        return o
    }
    private func idle(_ s: String) { _ = wait(s) { FileOps.shared.pending == 0 }; usleep(500_000) }

    private func files(_ photos: URL) {
        let fm = FileManager.default, base = out.appendingPathComponent("ops-\(getpid())")
        let a = base.appendingPathComponent("Quelle"), z = base.appendingPathComponent("Ziel")
        for d in [a, z] { try! fm.createDirectory(at: d, withIntermediateDirectories: true) }
        let src = try! FS.list(photos).images
        for it in src.prefix(12) { try! fm.copyItem(at: it.url, to: a.appendingPathComponent(it.name)) }
        try! fm.copyItem(at: src[20].url, to: z.appendingPathComponent(src[0].name))     // Namenskonflikt
        let a0 = sums(a), z0 = sums(z)
        Targets.all.forEach { Targets.drop(URL(fileURLWithPath: $0)) }

        ui { m.go(a) }
        _ = wait("Quelle") { m.grid.items.count == 12 && m.grid.visibleItems.allSatisfy { ThumbStore.shared.get($0) != nil } }
        ui { m.window.makeFirstResponder(m.grid); m.grid.select(0) }
        key(124, "", .shift); key(124, "", .shift)
        check("⇧→ wählt drei Bilder", ui { m.grid.chosen.count } == 3)
        ui { Targets.use(z) }
        shot("8-auswahl")
        key(9, "v"); check("V öffnet die Zielauswahl", ui { m.picker != nil })
        shot("9-ziel")
        key(18, "1"); idle("Verschieben")
        check("Drei verschoben", sums(a).count == 9 && sums(z).count == 4)
        check("Gleichnamige Datei am Ziel unverändert", sums(z)[src[0].name] == z0.values.first)
        check("Ansicht zeigt 9 Bilder", ui { m.grid.items.count } == 9)
        ui { m.undoLast() }; idle("Rückgängig")
        check("Ziffer 1 ist der Zielordner", Targets.all == [z.path])
        check("Rückgängig: alles wie vorher", sums(a) == a0 && sums(z) == z0)
        _ = wait("wieder 12") { m.grid.items.count == 12 }

        ui { m.grid.select(2) }; key(124, "", .shift)
        key(51, "\u{7f}", .command); idle("Löschen")
        check("Zwei gelöscht", sums(a).count == 10)
        ui { m.undoLast() }; idle("Rückgängig")
        check("Gelöschte sind wieder da", sums(a) == a0)
        _ = wait("wieder 12") { m.grid.items.count == 12 }

        ui { m.openViewer(m.grid.items[4]) }
        let shown = ui { m.viewer.current!.name }
        let next = ui { m.grid.items[5].name }
        key(117, ""); idle("Löschen groß")
        check("Großansicht: Entf löscht und zeigt das nächste", ui { m.viewer.current?.name } == next && !ui { m.viewer.isHidden } && sums(a).count == 11)
        _ = wait("scharf") { m.viewer.isSharp }
        shot("10-geloescht")
        ui { m.undoLast() }; idle("Rückgängig")
        _ = wait("wieder groß") { m.viewer.items.count == 12 && m.viewer.isSharp }
        check("Großansicht: ⌘Z bringt das Bild zurück", sums(a) == a0 && ui { m.viewer.current?.name } == shown)
        key(53, "\u{1b}")
        // Alles löschen und zurück
        ui { m.grid.selectAll(nil) }; key(117, ""); idle("alles")
        check("Alles gelöscht, Ordner leer", sums(a).isEmpty && ui { m.grid.items.isEmpty })
        ui { m.undoLast() }; idle("Rückgängig"); check("Alles zurück", sums(a) == a0)

        if FileOps.forced != nil { bin(a, a0) }

        naming(a)

        // Echte Maus: Rahmen aufziehen, dann auf die Ordnerkachel ziehen
        ui { m.go(base) }
        for i in 0..<2 { try! fm.copyItem(at: src[i].url, to: base.appendingPathComponent("lose\(i).jpg")) }
        ui { m.reload() }
        _ = wait("lose") { m.grid.items.count == 4 && m.grid.visibleItems.allSatisfy { ThumbStore.shared.get($0) != nil } }
        ui { m.grid.select(2) }; key(124, "", .shift)
        let (from, to) = ui { (center(3), center(1)) }
        mouse(.leftMouseDown, from)
        for k in 1...20 { let f = CGFloat(k) / 20; mouse(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f)) }
        usleep(400_000); shot("11-ziehen"); mouse(.leftMouseUp, to)
        usleep(1_500_000); idle("Ziehen")
        say((sums(z).count == 3 ? "OK      " : "HINWEIS ") + "Ziehen mit der Maus auf einen Ordner: \(sums(z).count - 1) von 2 angekommen")
        climb(a)
        try? fm.removeItem(at: base)
    }
    /// Eine Ebene höher: Kachel „…“ und Pfadzeile, mit echter Maus.
    private func climb(_ a: URL) {
        func open() { ui { m.go(a) }; _ = wait("Unterordner") { !m.grid.loading && m.folder.path == a.path && !m.grid.items.isEmpty }; usleep(900_000) }
        func click(_ p: CGPoint, _ n: Int64 = 1) {
            for t in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
                let e = CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)
                e?.setIntegerValueField(.mouseEventClickState, value: n); e?.post(tap: .cghidEventTap); usleep(30_000)
            }
        }
        let parent = a.deletingLastPathComponent()
        open()
        check("Kachel „…“ steht vor dem ersten Eintrag", ui { m.grid.up?.path == parent.path && m.grid.rect(-1).minX < m.grid.rect(0).minX && m.grid.rect(-1).minY == m.grid.rect(0).minY })
        ui { m.grid.selectAll(nil) }
        check("Alles auswählen lässt die Kachel „…“ aus", ui { m.grid.chosen.count == m.grid.items.count && !m.grid.marks.contains(-1) })
        shot("21-ebene-hoeher")
        ui { m.grid.select(1) }; key(124, "", .shift); key(124, "", .shift)
        ui { m.grid.show(m.grid.items, select: 0, keep: true) }; key(124, "", .shift)
        check("Auffrischen der Liste behält die Mehrfachauswahl", ui { m.grid.marks == IndexSet(1...4) })
        let p = ui { center(-1) }
        click(p); click(p, 2); usleep(1_200_000)
        check("Doppelklick auf „…“: genau eine Ebene höher, Ordner markiert", ui { m.folder.path == parent.path && m.grid.current?.name == a.lastPathComponent })
        open()
        let q = ui { () -> CGPoint in
            let s = m.path.spots[max(0, m.path.spots.count - 3)].rect
            let w = m.window.convertPoint(toScreen: m.path.convert(NSPoint(x: s.midX, y: s.midY), to: nil))
            return CGPoint(x: w.x, y: NSScreen.screens[0].frame.height - w.y)
        }
        click(q); usleep(1_200_000)
        check("Klick in die Pfadzeile: zwei Ebenen höher, Ordner markiert", ui { m.folder.path == parent.deletingLastPathComponent().path && m.grid.current?.name == parent.lastPathComponent })
    }
    /// Umbenennen: einzeln am Namen, Konflikt, Groß/Klein, Serie, Ordner; jeweils mit Rückgängig.
    private func naming(_ a: URL) {
        let fm = FileManager.default
        // Ausgangslage: genau die Dateien, die gerade da sind
        let s0 = sums(a), all = Set(s0.values)
        ui { m.go(a) }; _ = wait("Umbenennen") { m.folder.path == a.path && !m.grid.loading && m.grid.items.count == s0.count }
        func type(_ s: String) {
            ui { m.grid.editor!.stringValue = s; _ = m.grid.control(m.grid.editor!, textView: NSTextView(), doCommandBy: #selector(NSResponder.insertNewline(_:))) }
            idle("Umbenennen")
        }
        ui { m.window.makeFirstResponder(m.grid); m.grid.select(3) }
        let old = ui { m.grid.current!.name }, other = ui { m.grid.items[5].name }
        key(32, "u"); check("U öffnet das Namensfeld", ui { m.grid.editor?.stringValue } == (old as NSString).deletingPathExtension)
        shot("19-umbenennen")
        type((other as NSString).deletingPathExtension)
        check("Vorhandener Name wird abgelehnt, Feld bleibt offen", ui { m.grid.editor != nil } && sums(a) == s0)
        type("Zieleinlauf")
        check("Umbenannt, Endung und Inhalt erhalten", sums(a)["Zieleinlauf.jpg"] == s0[old] && sums(a)[old] == nil && sums(a).count == s0.count)
        check("Umbenanntes bleibt markiert", ui { m.grid.current?.name } == "Zieleinlauf.jpg")
        key(32, "u"); type("ZIELEINLAUF")
        check("Nur Groß/Klein geändert", (try? fm.contentsOfDirectory(atPath: a.path))?.contains("ZIELEINLAUF.jpg") == true)
        for _ in 0..<2 { ui { m.undoLast() }; idle("Rückgängig") }
        check("Rückgängig: alter Name", sums(a) == s0)
        _ = wait("Liste") { !m.grid.loading && m.grid.items.count == s0.count }

        func series(_ base: String) {
            ui { m.renameChosen(); m.dialog!.type(base) }
            _ = wait("Dialog") { m.window.attachedSheet != nil }
            if base == "Gardasee" { shot("20-serie") }
            sheetKey(36, "\r", "Eingabetaste bestätigt den Dialog"); usleep(300_000); idle("Serie")
        }
        ui { m.grid.selectAll(nil) }
        ui { m.renameChosen(); m.dialog!.type("Nein") }
        sheetKey(53, "\u{1b}", "Esc schließt den Dialog"); usleep(300_000); idle("Esc")
        check("Esc benennt nichts um", sums(a) == s0)
        series("Gardasee")
        let g = sums(a)
        check("Serie: alle durchnummeriert, kein Bild verloren", g.count == s0.count && g["Gardasee 01.jpg"] != nil && g[String(format: "Gardasee %02d.jpg", s0.count)] != nil && Set(g.values) == all)
        ui { m.grid.select(names: ["Gardasee 02.jpg", "Gardasee 03.jpg", "Gardasee 04.jpg"]) }
        series("Gardasee")
        let h = sums(a)
        check("Serie mit belegten Nummern überschreibt nichts", h.count == s0.count && Set(h.values) == all && h["Gardasee 01.jpg"] == g["Gardasee 01.jpg"])
        for _ in 0..<2 { ui { m.undoLast() }; idle("Rückgängig") }
        check("Rückgängig: alle alten Namen", sums(a) == s0)
        _ = wait("Liste") { !m.grid.loading && m.grid.items.count == s0.count }
        let n = s0.keys.sorted()
        ui { FileOps.shared.rename(zip(n, n.dropFirst() + [n[0]]).map { FileOps.Step(from: a.appendingPathComponent($0), to: a.appendingPathComponent($1)) }) { _ in } }; idle("Ringtausch")
        let r = sums(a)
        check("Ringtausch der Namen ohne Verlust", Set(r.keys) == Set(n) && zip(n, n.dropFirst()).allSatisfy { r[$1] == s0[$0] })
        ui { m.undoLast() }; idle("Rückgängig"); check("Ringtausch zurück", sums(a) == s0)

        // Ordner: eine frühere Löschung muss danach noch rückgängig gehen
        ui { m.go(a) }; _ = wait("Liste") { !m.grid.loading && m.grid.items.count == s0.count }
        ui { m.grid.select(0) }; key(117, ""); idle("Löschen")
        ui { m.goUp() }; _ = wait("hoch") { !m.grid.loading && m.grid.current?.name == a.lastPathComponent }
        key(120, ""); type("Quelle neu")
        let b = a.deletingLastPathComponent().appendingPathComponent("Quelle neu")
        check("Ordner umbenannt", !fm.fileExists(atPath: a.path) && sums(b).count == s0.count - 1)
        check("Ordner im Baum umbenannt", ui { m.grid.current?.name } == "Quelle neu")
        ui { m.undoLast() }; idle("Rückgängig"); check("Ordnername zurück", fm.fileExists(atPath: a.path) && !fm.fileExists(atPath: b.path))
        ui { m.undoLast() }; idle("Rückgängig"); check("Löschung davor auch noch zurück", sums(a) == s0)
    }
    /// Eigener Papierkorb: Anzeige im Baum, Zurücklegen, alte Tage getrennt löschen, leeren.
    private func bin(_ a: URL, _ a0: [String: String]) {
        let fm = FileManager.default, t = FileOps.forced!
        ui { m.go(a) }; _ = wait("Quelle") { m.grid.items.count == 12 }
        ui { m.grid.select(0) }; for _ in 0..<3 { key(124, "", .shift) }
        key(117, ""); idle("Löschen")
        _ = wait("Papierkorb im Baum") { m.tree.roots.contains { $0.bin && $0.title.contains("(4 ") } }
        ui { m.go(t) }; _ = wait("Papierkorb offen") { !m.grid.loading && m.grid.items.count == 4 }
        shot("12-papierkorb")
        ui { m.grid.select(0) }; key(124, "", .shift)
        ui { m.footLeft() }; idle("Zurücklegen")
        check("Zwei aus dem Papierkorb zurückgelegt", sums(a).count == 10 && sums(a).allSatisfy { a0[$0.key] == $0.value })
        let day = (try! fm.contentsOfDirectory(atPath: t.path)).first { !$0.hasPrefix(".") }!
        try! fm.copyItem(at: t.appendingPathComponent(day), to: t.appendingPathComponent("2026-01-05"))
        let b = FileOps.bins().first!
        check("Alte Bilder erkannt", b.files == 4 && b.oldFiles == 2 && b.oldDays.count == 1)
        ui { m.emptyTrash() }; _ = wait("Rückfrage") { m.window.attachedSheet != nil }
        check("Vor der Rückfrage ist nichts gelöscht", FileOps.bins().first?.files == 4)
        shot("13-leeren")
        sheetKey(53, "\u{1b}", "Esc bricht das Leeren ab"); usleep(500_000)
        check("Abbrechen löscht nichts", FileOps.bins().first?.files == 4)
        ui { m.emptyTrash() }; _ = wait("Rückfrage") { m.window.attachedSheet != nil }
        ui { m.window.endSheet(m.window.attachedSheet!, returnCode: .alertThirdButtonReturn) }; usleep(300_000); idle("alte")
        check("Nur die alten gelöscht", FileOps.bins().first?.files == 2 && FileOps.bins().first?.oldFiles == 0)
        ui { m.emptyTrash() }; _ = wait("Rückfrage") { m.window.attachedSheet != nil }
        ui { m.window.endSheet(m.window.attachedSheet!, returnCode: .alertSecondButtonReturn) }; usleep(300_000); idle("leeren")
        check("Papierkorb geleert, übrige Bilder unberührt", FileOps.bins().allSatisfy { $0.files == 0 } && sums(a).count == 10)
        _ = wait("Baum") { !m.tree.roots.contains { $0.bin } }
    }
    private func center(_ i: Int) -> CGPoint {
        let r = m.grid.rect(i), w = m.grid.convert(NSPoint(x: r.midX, y: r.minY + 8 + m.grid.tile / 2), to: nil)
        let s = m.window.convertPoint(toScreen: w)
        return CGPoint(x: s.x, y: NSScreen.screens[0].frame.height - s.y)
    }
    private func mouse(_ t: CGEventType, _ p: CGPoint) {
        CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(30_000)
    }

    private func run() {
        ui { m.window.setFrame(NSScreen.main!.visibleFrame, display: true) }
        say("Bildschirmgröße der Ansicht: \(PictureStore.shared.maxPx) px, \(ProcessInfo.processInfo.activeProcessorCount) Kerne, Netz-Simulation: \(IO.simMBps) MB/s, \(IO.simLatency * 1000) ms")
        let folder = (try? FS.list(dir))?.dirs.first?.url ?? dir
        let probe = (try? FS.list(folder))?.images ?? []
        for it in probe.prefix(3) {
            let a = now(), d = IO.readHead(it.url, 96 << 10), b = now()
            let i = d.flatMap { Pix.embeddedThumb($0) }, c = now()
            let s = IO.source(it, whole: true), f = now()
            let g = s.flatMap { Pix.decode($0, max: ThumbStore.px) }, h = now()
            say(String(format: "Einzelschritte %@ (%d KB): Anfang lesen %.1f, Mini-Bild %@ %.1f, ganz lesen %.1f, verkleinern %@ %.1f ms", it.name, Int(it.size) / 1024, b - a,
                       i.map { "\($0.width)x\($0.height)" } ?? "fehlt", c - b, f - c, g.map { "\($0.width)" } ?? "-", h - f))
        }

        ui { m.go(folder) }
        let tList = wait("Liste") { !m.grid.items.isEmpty }
        let tQuick = wait("grob") { m.grid.visibleItems.allSatisfy { ThumbStore.shared.get($0) != nil } }
        say("davon noch grob: \(ui { m.grid.visibleItems.filter { ThumbStore.shared.get($0)?.sharp == false }.count })")
        shot("1-grob")
        let n = ui { m.grid.visibleItems.count }
        let tSharp = wait("scharf") { m.grid.visibleItems.allSatisfy { ThumbStore.shared.get($0)?.sharp == true } }
        say(String(format: "Ordner öffnen, %d Bilder: Liste %.0f ms, %d sichtbare Vorschauen %.0f ms, scharf %.0f ms", ui { m.grid.items.count }, tList, n, tList + tQuick, tList + tQuick + 400 + tSharp))
        usleep(1_500_000)
        shot("2-uebersicht")

        // Durchblättern mit kurzem Hinsehen
        let first = ui { m.grid.items.first { !$0.isDir }! }
        ui { m.openViewer(first) }
        say(String(format: "Erstes Bild groß: %.0f ms", wait("erstes") { m.viewer.isSharp }))
        usleep(600_000)
        shot("3-bild")
        for pause in [500, 200, 0] {
            var t: [Double] = []
            for _ in 0..<25 {
                usleep(UInt32(pause) * 1000)
                let a = now(); ui { m.viewer.step(1) }
                _ = wait("Blättern") { m.viewer.isSharp }
                t.append(now() - a)
            }
            stat("Weiterblättern nach \(pause) ms Hinsehen, bis scharf", t)
        }
        // Zum Vergleich: jedes Bild erst beim Anzeigen vollständig öffnen
        let sample = ui { Array(m.viewer.items.suffix(12)) }
        stat("Vergleich ohne Vorausladen, volle Auflösung", sample.map { it in
            let a = now()
            if let s = IO.source(it, whole: true), let i = CGImageSourceCreateImageAtIndex(s, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary) { _ = Pix.render(i) }
            return now() - a
        })

        // Bedienung
        _ = wait("scharf") { m.viewer.isSharp }
        let i0 = ui { m.viewer.index }
        key(49, " "); check("Leertaste blättert weiter", ui { m.viewer.index } == i0 + 1)
        key(51, "\u{7f}"); check("Rücktaste blättert zurück", ui { m.viewer.index } == i0)
        _ = wait("scharf") { m.viewer.isSharp }
        let fitW = ui { m.viewer.pic.bounds.width }
        key(18, "1"); check("1 = Originalgröße", ui { m.viewer.pic.bounds.width } > fitW)
        let tFull = wait("volle Auflösung") { PictureStore.shared.get(m.viewer.current!)?.isFull == true }
        say(String(format: "Volle Auflösung beim Zoomen nach %.0f ms", tFull))
        shot("4-zoom")
        key(29, "0"); check("0 = einpassen", abs(ui { m.viewer.pic.bounds.width } - fitW) < 1)
        let old = ui { m.folder }
        let last = ui { m.viewer.items.count - 1 }
        key(119, ""); key(125, "")
        check("↓ nach dem letzten Bild zeigt wieder das erste", ui { m.viewer.index == 0 && m.folder == old })
        key(126, ""); check("↑ vor dem ersten Bild zeigt das letzte", ui { m.viewer.index } == last)
        key(125, ""); key(125, ""); check("↓ blättert im Ordner", ui { m.viewer.index } == 1)
        key(126, ""); check("↑ blättert im Ordner zurück", ui { m.viewer.index } == 0)
        key(123, ""); _ = wait("erster Ordner") { m.viewer.note == "Erster Ordner" }
        check("← bleibt beim ersten Ordner", ui { m.folder == old && !m.viewer.isHidden })
        key(124, ""); _ = wait("nächster Ordner") { m.folder != old && m.viewer.index == 0 }
        let all = (try? FS.list(dir))?.dirs.map(\.name) ?? []
        check("→ öffnet den nächsten Ordner", ui { m.folder.lastPathComponent } == all[1])
        key(123, ""); _ = wait("voriger Ordner") { m.folder == old && !m.viewer.isHidden }
        check("← öffnet den vorigen Ordner", true)
        for n in all.dropFirst() { key(124, ""); _ = wait("→ " + n) { m.folder.lastPathComponent == n } }
        key(124, ""); _ = wait("letzter Ordner") { m.viewer.note == "Letzter Ordner" }
        check("→ bleibt beim letzten Ordner", ui { m.folder.lastPathComponent } == all.last)
        for n in all.dropLast().dropFirst().reversed() { key(123, ""); _ = wait("← " + n) { m.folder.lastPathComponent == n } }
        _ = wait("scharf") { m.viewer.isSharp }
        shot("5-naechster-ordner")
        key(53, "\u{1b}"); check("Esc schließt die Ansicht", ui { m.viewer.isHidden })
        let here = ui { m.folder }
        ui { m.goUp() }
        _ = wait("hoch") { !m.grid.items.isEmpty }
        check("Ordner hoch, vorheriger Ordner ist markiert", ui { m.grid.current?.name } == here.lastPathComponent)
        shot("6-ordner")
        key(36, "\r"); _ = wait("hinein") { m.folder.path == here.path }
        check("Eingabe öffnet Ordner", true)

        // Zweiter Besuch: aus dem Zwischenspeicher
        ThumbStore.shared.forget()
        ui { m.go(folder) }
        let again = wait("erneut") { !m.grid.items.isEmpty && m.grid.visibleItems.allSatisfy { ThumbStore.shared.get($0)?.sharp == true } }
        say(String(format: "Zweiter Besuch, alle sichtbaren Vorschauen scharf: %.0f ms", again))
        // Weiterscrollen
        var sc: [Double] = []
        for _ in 0..<8 {
            let a = now()
            key(121, "")
            _ = wait("Scrollen") { m.grid.visibleItems.allSatisfy { ThumbStore.shared.get($0) != nil } }
            sc.append(now() - a); usleep(300_000)
        }
        stat("Seite weiterscrollen, bis alle Vorschauen da", sc)

        files(folder)
        let formats = dir.deletingLastPathComponent().appendingPathComponent("formate")
        if FileManager.default.fileExists(atPath: formats.path) {
            ui { m.go(formats) }
            _ = wait("Formate") { !m.grid.items.isEmpty && m.grid.visibleItems.allSatisfy { ThumbStore.shared.get($0)?.sharp == true } }
            for it in ui({ m.grid.items }) { check("Format \(it.name)", (ThumbStore.shared.get(it)?.image != nil) == !it.name.contains("kaputt")) }
            shot("7-formate")
            for it in ui({ m.grid.items }) where it.name.hasPrefix("gedreht") {
                // Mini-Bild und fertige Vorschau müssen gleich herum liegen
                guard let a = IO.readHead(it.url, 96 << 10).flatMap({ Pix.embeddedThumb($0) }), let b = ThumbStore.shared.get(it)?.image else { check("Mini-Bild \(it.name)", false); continue }
                check("Mini-Bild \(it.name) liegt richtig", Self.difference(a, b) < 14)
            }
        }
        let pdfs = dir.deletingLastPathComponent().appendingPathComponent("pdf")
        if FileManager.default.fileExists(atPath: pdfs.path) {
            ui { m.go(pdfs) }
            _ = wait("PDF") { !m.grid.loading && !m.grid.items.isEmpty && m.grid.visibleItems.allSatisfy { ThumbStore.shared.get($0)?.sharp == true } }
            for it in ui({ m.grid.items }) { check("PDF-Vorschau \(it.name)", (ThumbStore.shared.get(it)?.image != nil) != it.name.contains("gesperrt")) }
            shot("16-pdf-uebersicht")
            let square = ui { m.grid.rect(0) }
            ui { m.setTall(true) }
            let up = ui { m.grid.rect(0) }
            check("Hochformat-Kacheln: gleiche Breite, höher", up.width == square.width && up.height > square.height * 1.3)
            shot("16b-pdf-hochformat")
            ui { m.setTall(false) }
            let i = ui { m.grid.items.firstIndex { $0.name == "drei-seiten.pdf" }! }
            let a = now(); ui { m.openViewer(m.grid.items[i]) }; _ = wait("PDF groß") { m.viewer.isSharp }
            say("PDF groß nach \(Int(now() - a)) ms, " + ui { PictureStore.shared.get(m.viewer.shown!)!.info })
            key(125, ""); _ = wait("Seite 2") { m.viewer.isSharp }
            check("↓ blättert auf Seite 2", ui { m.viewer.page } == 1 && ui { PictureStore.shared.get(m.viewer.shown!)!.info }.hasPrefix("Seite 2 von 3"))
            shot("17-pdf-seite2")
            key(18, "1"); _ = wait("PDF scharf") { PictureStore.shared.get(m.viewer.shown!)?.isFull == true }; shot("18-pdf-zoom"); key(29, "0")
            key(126, ""); check("↑ blättert zurück", ui { m.viewer.page } == 0)
            key(125, ""); key(125, ""); _ = wait("Seite 3") { m.viewer.isSharp }
            check("Seite 3 ist quer (gedrehte Seite)", ui { let f = PictureStore.shared.get(m.viewer.shown!)!.full; return f.width > f.height })
            key(125, ""); check("Nach der letzten Seite kommt die nächste Datei", ui { m.viewer.index == i + 1 && m.viewer.page == 0 })
            key(51, "\u{7f}"); key(49, " "); check("Leertaste wechselt sofort die Datei", ui { m.viewer.index } == i + 1)
            key(53, "\u{1b}")
        }
        let raws = dir.deletingLastPathComponent().appendingPathComponent("roh-echt")
        if let l = try? FS.list(raws), !l.images.isEmpty {
            for it in l.images {
                let a = now(), r = RawPreview.read(it), b = now()
                let s = IO.source(it, whole: false).flatMap { Pix.decode($0, max: 1920) }, c = now()
                say("Datei \(it.name) (\(it.size / 1_000_000) MB): eingebettet " + (r.map { "\($0.width)x\($0.height), \($0.jpeg.count / 1024) KB, Drehung \($0.orientation)" } ?? "keins")
                    + " in \(Int(b - a)) ms, Gegenprobe über macOS " + (s.map { "\($0.width)x\($0.height)" } ?? "nein") + " in \(Int(c - b)) ms")
            }
            ui { m.go(raws) }
            _ = wait("Rohdaten") { !m.grid.items.isEmpty && m.grid.visibleItems.allSatisfy { ThumbStore.shared.get($0)?.sharp == true } }
            shot("14-rohdaten")
            for it in ui({ m.grid.items }) {
                let mine = ThumbStore.shared.get(it)?.image, sys = IO.source(it, whole: false).flatMap { Pix.decode($0, max: 400) }
                check("Format \(it.name): Vorschau", mine != nil)
                if let mine, let sys { say("        Abweichung zu macOS \(Int(Self.difference(mine, sys))), Lage " + ((mine.width > mine.height) == (sys.width > sys.height) ? "gleich" : "ANDERS")) }
                let a = now()
                ui { m.openViewer(it) }
                _ = wait("groß \(it.name)") { m.viewer.isSharp || PictureStore.shared.isBroken(it) }
                say("        groß nach \(Int(now() - a)) ms: " + ui { PictureStore.shared.get(it)?.info ?? "NICHT LESBAR" })
                check("Format \(it.name): groß", ui { PictureStore.shared.get(it) != nil })
                check("Format \(it.name): unverzerrt, wie die Vorschau", ui {
                    guard let p = PictureStore.shared.get(it), let t = mine else { return false }
                    let r = p.full.width / p.full.height
                    return abs(r / (CGFloat(p.image.width) / CGFloat(p.image.height)) - 1) < 0.04 && abs(r / (CGFloat(t.width) / CGFloat(t.height)) - 1) < 0.04
                })
                shot("15-" + it.name.replacingOccurrences(of: ".", with: "-"))
                key(53, "\u{1b}")
            }
        }
        let huge = dir.deletingLastPathComponent().appendingPathComponent("riesig")
        if FileManager.default.fileExists(atPath: huge.path) {
            let a = now()
            ui { m.go(huge) }
            _ = wait("Riesig") { !m.grid.items.isEmpty }
            say(String(format: "Ordner mit %d Dateien gelistet: %.0f ms", ui { m.grid.items.count }, now() - a))
            key(119, ""); check("Ende springt ans Ende", ui { m.grid.selected } == ui { m.grid.items.count } - 1)
            _ = wait("Riesig Ende") { m.grid.visibleItems.allSatisfy { ThumbStore.shared.get($0) != nil } }
        }
        try? log.joined(separator: "\n").write(to: out.appendingPathComponent("messung.txt"), atomically: true, encoding: .utf8)
        exit(log.contains { $0.hasPrefix("FEHLER") } ? 1 : 0)
    }
}
