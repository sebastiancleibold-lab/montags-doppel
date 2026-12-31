import AppKit

/// Vorschau-Raster. Zeichnet nur sichtbare Zellen selbst, bleibt daher auch bei Zehntausenden Bildern flüssig.
final class GridView: NSView, NSDraggingSource, NSTextFieldDelegate {
    var items: [Item] = [] { didSet { for (i, it) in items.enumerated() { it.index = i } } }
    private(set) var selected = -1           // Tastaturmarke
    private(set) var marks = IndexSet()      // alles Ausgewählte
    private var anchor = 0
    var onDelete: (() -> Void)?
    var onMove: (() -> Void)?
    var onRename: (() -> Void)?
    var onNamed: ((Item, String) -> String?)?    // Rückgabe: Grund, warum es nicht geht
    var onDrop: ((URL) -> Void)?             // Auswahl auf eine Ordnerkachel gezogen
    /// Übergeordneter Ordner: Kachel „…“ ganz vorne. Sie gehört nicht zu `items` und hat die Nummer -1,
    /// lässt sich also weder auswählen noch umbenennen oder löschen.
    var up: URL? { didSet { if (up == nil) != (oldValue == nil) { relayout() }; needsDisplay = true } }
    private var lead: Int { up == nil ? 0 : 1 }
    /// Ausgewählte Bilder; Ordner lassen sich bewusst nicht verschieben oder löschen.
    var chosen: [Item] { marks.filter { items.indices.contains($0) }.map { items[$0] }.filter { !$0.isDir } }
    var thumb: CGFloat = 170 { didSet { relayout(); scrollToSelection() } }
    var onOpen: ((Item) -> Void)?
    var onSelect: ((Item?) -> Void)?
    var onUp: (() -> Void)?
    var onFolderFlip: ((Bool) -> Void)?
    var loading = true
    private var cols = 1
    /// Hochformat-Kacheln im A4-Verhältnis; die Vorschau steht immer ganz darin, nie beschnitten.
    var tall = false { didSet { if tall != oldValue { relayout(); scrollToSelection() } } }
    var tile: CGFloat { tall ? (thumb * 1.414).rounded() : thumb }
    private var cell: NSSize { NSSize(width: thumb + 16, height: tile + 34) }
    private var left: CGFloat = 0
    private var lastTop: CGFloat = 0

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func becomeFirstResponder() -> Bool { needsDisplay = true; return true }
    override func resignFirstResponder() -> Bool { needsDisplay = true; return true }

    /// keep: Dieselbe Ansicht wird nur aufgefrischt, eine Mehrfachauswahl bleibt bestehen.
    func show(_ list: [Item], select: Int, keep: Bool = false) {
        if editor != nil { cancelEdit() }
        func path(_ i: Int) -> String? { items.indices.contains(i) ? items[i].url.path : nil }
        let many = keep && marks.count > 1 ? Set(marks.compactMap(path)) : [], from = path(anchor), at = path(selected)
        items = list
        selected = list.indices.contains(select) ? select : (list.isEmpty ? -1 : 0)
        marks = selected >= 0 ? [selected] : []
        anchor = max(0, selected)
        if !many.isEmpty {
            let still = IndexSet(list.indices.filter { many.contains(list[$0].url.path) })
            if let f = still.first {
                marks = still
                anchor = list.firstIndex { $0.url.path == from } ?? f
                selected = list.firstIndex { $0.url.path == at } ?? f
            }
        }
        relayout()
        if selected <= 0 { enclosingScrollView?.contentView.scroll(to: .zero) } else { scrollToSelection() }
        enclosingScrollView.map { $0.reflectScrolledClipView($0.contentView) }
        needsDisplay = true
        visibleChanged()
        onSelect?(current)
    }
    var current: Item? { items.indices.contains(selected) ? items[selected] : nil }

    func relayout() {
        if editor != nil { cancelEdit() }
        guard let sv = enclosingScrollView else { return }
        let w = sv.contentSize.width
        cols = max(1, Int(w / cell.width))
        left = max(0, (w - CGFloat(cols) * cell.width) / 2)
        let rows = (items.count + lead + cols - 1) / cols
        setFrameSize(NSSize(width: w, height: max(sv.contentSize.height, CGFloat(rows) * cell.height + 8)))
        needsDisplay = true
        visibleChanged()
    }
    func rect(_ i: Int) -> NSRect {
        let n = i + lead
        return NSRect(x: left + CGFloat(n % cols) * cell.width, y: 4 + CGFloat(n / cols) * cell.height, width: cell.width, height: cell.height)
    }
    private func range(_ r: NSRect) -> Range<Int> {
        let a = max(0, max(0, Int((r.minY - 4) / cell.height)) * cols - lead)
        let b = (max(0, Int((r.maxY - 4) / cell.height)) + 1) * cols - lead
        return min(a, items.count)..<min(max(a, b), items.count)
    }
    var visibleItems: [Item] { items[range(visibleRect)].filter { !$0.isDir } }

    func visibleChanged() {
        guard window != nil, !isHiddenOrHasHiddenAncestor else { return }
        let v = visibleRect
        let down = v.minY >= lastTop
        lastTop = v.minY
        let vis = range(v), n = max(vis.count * 2, 20)
        let ahead = down ? vis.upperBound..<min(items.count, vis.upperBound + n) : max(0, vis.lowerBound - n)..<vis.lowerBound
        ThumbStore.shared.want(visible: items[vis].filter { !$0.isDir }, ahead: items[ahead].filter { !$0.isDir })
    }
    func refresh(_ it: Item) {
        if items.indices.contains(it.index), items[it.index].key == it.key { return setNeedsDisplay(rect(it.index)) }
        // Bestellt vor dem erneuten Lesen des Ordners: dieselbe Datei kann jetzt woanders stehen
        if let i = range(visibleRect).first(where: { items[$0].key == it.key }) { setNeedsDisplay(rect(i)) }
    }

    override func draw(_ dirty: NSRect) {
        guard let c = NSGraphicsContext.current?.cgContext else { return }
        NSColor.textBackgroundColor.setFill(); dirty.fill()
        if let u = up, rect(-1).intersects(dirty) { drawUp(u) }
        if items.isEmpty {
            let s = loading ? "Wird gelesen …" : "Keine Bilder in diesem Ordner"
            (s as NSString).draw(at: up == nil ? NSPoint(x: 24, y: 24) : NSPoint(x: rect(-1).maxX + 16, y: rect(-1).minY + tile / 2), withAttributes: [.font: NSFont.systemFont(ofSize: 14), .foregroundColor: NSColor.secondaryLabelColor])
            return
        }
        let focus = window?.firstResponder === self
        let ps = NSMutableParagraphStyle(); ps.alignment = .center; ps.lineBreakMode = .byTruncatingMiddle
        for i in range(dirty) {
            let it = items[i], r = rect(i), sel = marks.contains(i)
            if sel {
                (focus ? NSColor.controlAccentColor : NSColor.unemphasizedSelectedContentBackgroundColor).setFill()
                NSBezierPath(roundedRect: r.insetBy(dx: 2, dy: 2), xRadius: 7, yRadius: 7).fill()
            } else if i == dropTarget {
                NSColor.controlAccentColor.withAlphaComponent(0.3).setFill()
                NSBezierPath(roundedRect: r.insetBy(dx: 2, dy: 2), xRadius: 7, yRadius: 7).fill()
            }
            let box = NSRect(x: r.minX + 8, y: r.minY + 8, width: thumb, height: tile)
            if it.isDir {
                Self.drawFolder(in: box.insetBy(dx: thumb * 0.2, dy: (tile - thumb * 0.48) / 2))
            } else if let t = ThumbStore.shared.get(it) {
                if let img = t.image {
                    let f = min(box.width / CGFloat(img.width), box.height / CGFloat(img.height))
                    let w = CGFloat(img.width) * f, h = CGFloat(img.height) * f
                    let d = NSRect(x: box.midX - w / 2, y: box.midY - h / 2, width: w, height: h)
                    c.saveGState()
                    c.interpolationQuality = .medium
                    c.translateBy(x: d.minX, y: d.maxY); c.scaleBy(x: 1, y: -1)
                    c.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
                    if it.isPDF { c.setStrokeColor(NSColor.tertiaryLabelColor.cgColor); c.setLineWidth(1); c.stroke(CGRect(x: 0.5, y: 0.5, width: w - 1, height: h - 1)) }
                    c.restoreGState()
                } else {
                    ("nicht lesbar" as NSString).draw(in: box.insetBy(dx: 0, dy: tile / 2 - 8), withAttributes: [
                        .font: NSFont.systemFont(ofSize: 11), .foregroundColor: NSColor.tertiaryLabelColor, .paragraphStyle: ps])
                }
            } else {
                NSColor.quaternaryLabelColor.setFill()
                box.insetBy(dx: thumb * 0.08, dy: tile * 0.2).fill()
            }
            (it.name as NSString).draw(in: NSRect(x: r.minX + 6, y: box.maxY + 4, width: r.width - 12, height: 16), withAttributes: [
                .font: NSFont.systemFont(ofSize: 11), .paragraphStyle: ps,
                .foregroundColor: sel && focus ? NSColor.alternateSelectedControlTextColor : NSColor.labelColor])
        }
    }
    private func drawUp(_ u: URL) {
        let r = rect(-1), box = NSRect(x: r.minX + 8, y: r.minY + 8, width: thumb, height: tile)
        if dropTarget == -1 {
            NSColor.controlAccentColor.withAlphaComponent(0.3).setFill()
            NSBezierPath(roundedRect: r.insetBy(dx: 2, dy: 2), xRadius: 7, yRadius: 7).fill()
        }
        let f = box.insetBy(dx: thumb * 0.2, dy: (tile - thumb * 0.48) / 2), d = f.width * 0.11
        Self.drawFolder(in: f)
        NSColor.white.setFill()
        for k in 0..<3 {
            let x = f.midX + CGFloat(k - 1) * d * 1.8 - d / 2
            NSBezierPath(ovalIn: NSRect(x: x, y: f.minY + f.height * 0.61 - d / 2, width: d, height: d)).fill()
        }
        let ps = NSMutableParagraphStyle(); ps.alignment = .center; ps.lineBreakMode = .byTruncatingMiddle
        ("↑ " + PathBar.title(u) as NSString).draw(in: NSRect(x: r.minX + 6, y: box.maxY + 4, width: r.width - 12, height: 16), withAttributes: [
            .font: NSFont.systemFont(ofSize: 11), .paragraphStyle: ps, .foregroundColor: NSColor.secondaryLabelColor])
    }
    /// Selbst gezeichnet: Das Ordnersymbol des Systems wird beim ersten Mal über einen Systemdienst geholt und kann die Oberfläche anhalten.
    private static func drawFolder(in r: NSRect) {
        let k = r.width * 0.06
        NSColor(srgbRed: 0.24, green: 0.60, blue: 0.86, alpha: 1).setFill()
        NSBezierPath(roundedRect: NSRect(x: r.minX, y: r.minY, width: r.width * 0.45, height: r.height * 0.4), xRadius: k, yRadius: k).fill()
        NSBezierPath(roundedRect: NSRect(x: r.minX, y: r.minY + r.height * 0.12, width: r.width, height: r.height * 0.6), xRadius: k, yRadius: k).fill()
        NSColor(srgbRed: 0.45, green: 0.78, blue: 0.97, alpha: 1).setFill()
        NSBezierPath(roundedRect: NSRect(x: r.minX, y: r.minY + r.height * 0.22, width: r.width, height: r.height * 0.78), xRadius: k, yRadius: k).fill()
    }

    func select(_ i: Int, extend: Bool = false) {
        guard !items.isEmpty else { return }
        let n = min(max(0, i), items.count - 1)
        selected = n
        if extend { mark(IndexSet(integersIn: min(anchor, n)...max(anchor, n))) } else { anchor = n; mark([n]) }
        scrollToSelection()
        onSelect?(current)
    }
    private func mark(_ s: IndexSet) {
        for i in marks.symmetricDifference(s) where items.indices.contains(i) { setNeedsDisplay(rect(i)) }
        marks = s
    }
    private func toggle(_ i: Int) {
        var m = marks
        if m.contains(i), m.count > 1 { m.remove(i); selected = m.integerLessThan(i) ?? m.first! } else { m.insert(i); selected = i }
        anchor = i
        mark(m)
        onSelect?(current)
    }
    override func selectAll(_ sender: Any?) {
        let pics = IndexSet(items.indices.filter { !items[$0].isDir })
        guard !pics.isEmpty else { return }
        mark(pics); onSelect?(current)
    }
    func scrollToSelection() { if selected >= 0 { scrollToVisible(rect(selected).insetBy(dx: 0, dy: -4)) } }

    /// Diese Namen markieren, die Marke auf den ersten setzen
    func select(names: Set<String>) {
        let s = IndexSet(items.indices.filter { names.contains(items[$0].name) })
        guard let f = s.first else { return }
        select(f); mark(s); onSelect?(current)
    }

    // MARK: Umbenennen an Ort und Stelle

    private(set) var editor: NSTextField?
    private var edited: Item?, nameClick: Timer?
    func editName() {
        guard editor == nil, let it = current else { return }
        scrollToSelection()
        let r = rect(selected)
        let f = NSTextField(frame: NSRect(x: r.minX + 3, y: r.minY + 8 + tile + 1, width: r.width - 6, height: 21))
        f.font = .systemFont(ofSize: 11); f.alignment = .center
        f.cell?.isScrollable = true; f.cell?.wraps = false
        f.stringValue = Names.stem(it); f.delegate = self
        editor = f; edited = it
        addSubview(f)
        window?.makeFirstResponder(f)
        f.currentEditor()?.selectAll(nil)
    }
    /// next: gleich den nächsten Eintrag umbenennen (Tabulatortaste)
    private func endEdit(keep: Bool, next: Bool = false) {
        guard let f = editor, let it = edited else { return }
        let s = f.stringValue.trimmingCharacters(in: .whitespaces)
        let follower = next && items.indices.contains(selected + 1) ? items[selected + 1] : nil
        if keep, s != Names.stem(it), let why = onNamed?(it, s) {
            NSSound.beep(); f.toolTip = why; f.textColor = .systemRed
            return
        }
        editor = nil; edited = nil
        f.delegate = nil; f.removeFromSuperview()
        window?.makeFirstResponder(self)
        if let n = follower, let i = items.firstIndex(where: { $0 === n }) { select(i); editName() }
    }
    func cancelEdit() { endEdit(keep: false) }
    func control(_ c: NSControl, textView: NSTextView, doCommandBy s: Selector) -> Bool {
        switch s {
        case #selector(NSResponder.insertNewline(_:)): endEdit(keep: true)
        case #selector(NSResponder.insertTab(_:)): endEdit(keep: true, next: true)
        case #selector(NSResponder.cancelOperation(_:)): endEdit(keep: false)
        default: return false
        }
        return true
    }
    func controlTextDidChange(_ n: Notification) { editor?.textColor = .labelColor }
    func controlTextDidEndEditing(_ n: Notification) {      // Klick in den Baum o. Ä.
        if editor != nil { endEdit(keep: true) }
        if editor != nil { cancelEdit() }
    }

    // MARK: Maus

    private var pressAt = NSPoint.zero, pressed: Int?, onPicture = false, collapse = false, moved = false
    private var soleBefore: Int?, upPressed = false
    private var band: NSRect?, before = IndexSet()
    private let bandLayer = CALayer()

    private func onUpTile(_ p: NSPoint) -> Bool { up != nil && rect(-1).contains(p) }
    private func index(at p: NSPoint) -> Int? { range(NSRect(x: 0, y: p.y, width: 1, height: 1)).first { rect($0).contains(p) } }
    /// Bild und Name; der leere Rand der Zelle gehört dem Auswahlrahmen.
    private func body(_ i: Int) -> [NSRect] {
        let r = rect(i), box = NSRect(x: r.minX + 8, y: r.minY + 8, width: thumb, height: tile)
        let label = NSRect(x: box.minX, y: box.maxY + 2, width: thumb, height: 18)
        guard !items[i].isDir, let g = ThumbStore.shared.get(items[i])?.image else { return [box.insetBy(dx: thumb * 0.15, dy: tile * 0.15), label] }
        let f = min(thumb / CGFloat(g.width), tile / CGFloat(g.height)), w = CGFloat(g.width) * f, h = CGFloat(g.height) * f
        return [NSRect(x: box.midX - w / 2, y: box.midY - h / 2, width: w, height: h), label]
    }
    override func mouseDown(with e: NSEvent) {
        nameClick?.invalidate(); nameClick = nil
        if editor != nil { endEdit(keep: true); if editor != nil { return } }       // daneben klicken übernimmt, wie im Finder
        window?.makeFirstResponder(self)
        pressAt = convert(e.locationInWindow, from: nil)
        upPressed = onUpTile(pressAt)
        if upPressed { return }
        pressed = index(at: pressAt); moved = false; collapse = false; band = nil
        let add = e.modifierFlags.contains(.command), more = e.modifierFlags.contains(.shift)
        before = add || more ? marks : []
        soleBefore = marks.count == 1 ? marks.first : nil
        guard let i = pressed else { return }
        onPicture = body(i).contains { $0.contains(pressAt) }
        guard onPicture else { return }
        if e.clickCount == 2, !add, !more { select(i); onOpen?(items[i]); return }
        if add { toggle(i) } else if more { select(i, extend: true) } else if marks.count > 1, marks.contains(i) { collapse = true } else { select(i) }
    }
    override func mouseDragged(with e: NSEvent) {
        if upPressed { return }
        let p = convert(e.locationInWindow, from: nil)
        if !moved, hypot(p.x - pressAt.x, p.y - pressAt.y) < 5 { return }
        if pressed != nil, onPicture {
            if !moved { moved = true; collapse = false; startDrag(e) }
            return
        }
        moved = true
        let r = NSRect(x: min(p.x, pressAt.x), y: min(p.y, pressAt.y), width: abs(p.x - pressAt.x), height: abs(p.y - pressAt.y))
        band = r
        var hit = before
        for i in range(r) where body(i).contains(where: { $0.intersects(r) }) { hit.insert(i) }
        mark(hit)
        if bandLayer.superlayer == nil {
            bandLayer.borderWidth = 1
            bandLayer.borderColor = NSColor.controlAccentColor.cgColor
            bandLayer.backgroundColor = NSColor.controlAccentColor.withAlphaComponent(0.15).cgColor
            bandLayer.zPosition = 10
            wantsLayer = true; layer?.addSublayer(bandLayer)
        }
        CATransaction.begin(); CATransaction.setDisableActions(true); bandLayer.frame = r; CATransaction.commit()
        autoscroll(with: e)
    }
    override func mouseUp(with e: NSEvent) {
        if upPressed {
            // Ein Klick genügt; der zweite eines Doppelklicks darf nicht noch eine Ebene höher springen
            upPressed = false
            if e.clickCount == 1, onUpTile(convert(e.locationInWindow, from: nil)) { onUp?() }
            return
        }
        bandLayer.removeFromSuperlayer()
        guard let i = pressed else {
            if !moved, before.isEmpty, selected >= 0 { select(selected) }
            if band != nil { finishBand() }
            return
        }
        if band != nil { finishBand() } else if !moved, !onPicture {
            // Klick neben das Bild, aber in seine Zelle, zählt wie ein Klick darauf
            if e.modifierFlags.contains(.command) { toggle(i) } else { select(i, extend: e.modifierFlags.contains(.shift)) }
            if e.clickCount == 2 { onOpen?(items[i]) }
        } else if collapse { select(i) } else if !moved, onPicture, e.clickCount == 1, soleBefore == i, marks == [i], body(i)[1].contains(pressAt),
                  e.modifierFlags.intersection([.command, .shift, .option, .control]).isEmpty {
            // Zweiter ruhiger Klick auf den Namen; etwas warten, es könnte ein Doppelklick werden
            nameClick = Timer.scheduledTimer(withTimeInterval: NSEvent.doubleClickInterval, repeats: false) { [weak self] _ in self?.editName() }
        }
    }
    private func finishBand() {
        band = nil
        if let f = marks.first { selected = f; anchor = f } else if selected >= 0 { mark([selected]) }
        onSelect?(current)
    }
    override func menu(for e: NSEvent) -> NSMenu? {
        guard let i = index(at: convert(e.locationInWindow, from: nil)) else { return nil }
        window?.makeFirstResponder(self)
        if !marks.contains(i) { select(i) }
        let m = NSMenu()
        if !chosen.isEmpty {
            m.addItem(withTitle: "Verschieben …", action: #selector(MainController.moveChosen), keyEquivalent: "")
            m.addItem(withTitle: "Löschen", action: #selector(MainController.deleteChosen), keyEquivalent: "")
        }
        m.addItem(withTitle: "Umbenennen", action: #selector(MainController.renameChosen), keyEquivalent: "")
        m.addItem(.separator())
        m.addItem(withTitle: "Im Finder zeigen", action: #selector(MainController.reveal), keyEquivalent: "")
        return m
    }

    // MARK: Ziehen

    private var dropTarget: Int?
    private func startDrag(_ e: NSEvent) {
        let c = chosen
        guard !c.isEmpty else { return }
        let di: [NSDraggingItem] = c.map { it in
            let d = NSDraggingItem(pasteboardWriter: it.url as NSURL)
            let g = ThumbStore.shared.get(it)?.image
            let f = g.map { min(90 / CGFloat($0.width), 90 / CGFloat($0.height)) } ?? 1
            let size = g.map { NSSize(width: CGFloat($0.width) * f, height: CGFloat($0.height) * f) } ?? NSSize(width: 60, height: 60)
            d.setDraggingFrame(NSRect(x: pressAt.x - size.width / 2, y: pressAt.y - size.height / 2, width: size.width, height: size.height),
                               contents: g.map { NSImage(cgImage: $0, size: size) })
            return d
        }
        let s = beginDraggingSession(with: di, event: e, source: self)
        s.draggingFormation = .pile
    }
    func draggingSession(_ s: NSDraggingSession, sourceOperationMaskFor c: NSDraggingContext) -> NSDragOperation {
        c == .withinApplication ? .move : .copy      // nach draußen (Finder, Mail) immer nur als Kopie
    }
    private func target(_ i: NSDraggingInfo) -> Int? {
        guard i.draggingSource as? GridView === self else { return nil }
        let p = convert(i.draggingLocation, from: nil)
        if onUpTile(p) { return -1 }
        guard let n = index(at: p), items[n].isDir else { return nil }
        return n
    }
    private func setTarget(_ n: Int?) {
        if n == dropTarget { return }
        for i in [dropTarget, n].compactMap({ $0 }) where i == -1 || items.indices.contains(i) { setNeedsDisplay(rect(i)) }
        dropTarget = n
    }
    override func draggingEntered(_ s: NSDraggingInfo) -> NSDragOperation { draggingUpdated(s) }
    override func draggingUpdated(_ s: NSDraggingInfo) -> NSDragOperation { setTarget(target(s)); return dropTarget == nil ? [] : .move }
    override func draggingExited(_ s: NSDraggingInfo?) { setTarget(nil) }
    override func performDragOperation(_ s: NSDraggingInfo) -> Bool {
        guard let n = target(s), let u = n == -1 ? up : items[n].url else { return false }
        setTarget(nil)
        DispatchQueue.main.async { self.onDrop?(u) }
        return true
    }

    override func keyDown(with e: NSEvent) {
        nameClick?.invalidate(); nameClick = nil
        let page = max(1, Int(visibleRect.height / cell.height)) * cols
        let cmd = e.modifierFlags.contains(.command), ext = e.modifierFlags.contains(.shift)
        switch e.keyCode {
        case 123: select(selected - 1, extend: ext)
        case 124: select(selected + 1, extend: ext)
        case 125: if selected + cols < items.count || (selected + lead) / cols < (items.count - 1 + lead) / cols { select(selected + cols, extend: ext) }
        case 126: if cmd { onUp?() } else if selected - cols >= 0 { select(selected - cols, extend: ext) }
        case 116: select(selected - page, extend: ext)
        case 121: select(selected + page, extend: ext)
        case 115: select(0, extend: ext)
        case 119: select(items.count - 1, extend: ext)
        case 36, 76, 49: if let it = current { onOpen?(it) }
        case 51: cmd ? onDelete?() : onUp?()
        case 117: onDelete?()
        case 120: onRename?()        // F2
        case 53: if selected >= 0 { select(selected) }
        default:
            if !cmd, e.charactersIgnoringModifiers?.lowercased() == "v" { onMove?(); return }
            if !cmd, e.charactersIgnoringModifiers?.lowercased() == "u" { onRename?(); return }
            // Namen antippen springt zum ersten passenden Eintrag
            if !cmd, let ch = e.charactersIgnoringModifiers, ch.count == 1, ch.first!.isLetter || ch.first!.isNumber,
               let i = items.firstIndex(where: { $0.name.lowercased().hasPrefix(ch.lowercased()) }) { select(i) } else { super.keyDown(with: e) }
        }
    }
}

/// Anklickbarer Pfad: Fotos › 2026 › Tegernsee. Reicht der Platz nicht, werden die obersten Ebenen zu „…“.
final class PathBar: NSView {
    private(set) var parts: [(title: String, url: URL)] = []
    private(set) var spots: [(rect: NSRect, index: Int, text: String)] = []
    private var hover: Int?
    var onOpen: ((URL) -> Void)?
    private static let gap: CGFloat = 16
    private static let plain = NSFont.systemFont(ofSize: 13), strong = NSFont.systemFont(ofSize: 13, weight: .semibold)

    static func title(_ u: URL) -> String { u.path == "/" ? "Mac" : u.path == "/Volumes" ? "Laufwerke" : u.lastPathComponent }
    /// Beginnt bei der Freigabe oder beim eigenen Benutzerordner, sonst ganz oben.
    func show(_ u: URL) {
        var all = [u]
        let home = NSHomeDirectory()
        while let p = all.first, p.path != "/", p.path != home, p.deletingLastPathComponent().path != "/Volumes" { all.insert(p.deletingLastPathComponent(), at: 0) }
        parts = all.map { (Self.title($0), $0) }
        hover = nil; toolTip = u.path
        place()
    }
    private func width(_ i: Int) -> CGFloat {
        let f = i == parts.count - 1 ? Self.strong : Self.plain
        return ceil((parts[i].title as NSString).size(withAttributes: [.font: f]).width)
    }
    private func place() {
        spots = []; needsDisplay = true
        guard !parts.isEmpty else { return }
        var first = parts.count - 1, sum = width(first)
        while first > 0 {
            let w = width(first - 1) + Self.gap
            let dots: CGFloat = first > 1 ? 14 + Self.gap : 0
            if sum + w + dots > bounds.width { break }
            sum += w; first -= 1
        }
        var x: CGFloat = 0
        if first > 0 { spots.append((NSRect(x: 0, y: 0, width: 14, height: bounds.height), first - 1, "…")); x = 14 + Self.gap }
        for i in first..<parts.count {
            let w = min(width(i), max(0, bounds.width - x))
            spots.append((NSRect(x: x, y: 0, width: w, height: bounds.height), i, parts[i].title))
            x += w + Self.gap
        }
    }
    override var intrinsicContentSize: NSSize { NSSize(width: 60, height: 22) }
    override func setFrameSize(_ s: NSSize) { super.setFrameSize(s); place() }
    override func draw(_ dirty: NSRect) {
        let ps = NSMutableParagraphStyle(); ps.lineBreakMode = .byTruncatingMiddle
        let y = (bounds.height - 17) / 2
        for (k, s) in spots.enumerated() {
            let last = s.index == parts.count - 1
            let color: NSColor = last ? .labelColor : hover == k ? .controlAccentColor : .secondaryLabelColor
            var a: [NSAttributedString.Key: Any] = [.font: last ? Self.strong : Self.plain, .paragraphStyle: ps, .foregroundColor: color]
            if hover == k, !last { a[.underlineStyle] = NSUnderlineStyle.single.rawValue }
            (s.text as NSString).draw(in: NSRect(x: s.rect.minX, y: y, width: s.rect.width + 1, height: 17), withAttributes: a)
            if !last { ("›" as NSString).draw(at: NSPoint(x: s.rect.maxX + 5, y: y), withAttributes: [.font: Self.plain, .foregroundColor: NSColor.tertiaryLabelColor]) }
        }
    }
    private func spot(_ e: NSEvent) -> Int? {
        let p = convert(e.locationInWindow, from: nil)
        return spots.firstIndex { $0.rect.insetBy(dx: -4, dy: 0).contains(p) && $0.index < parts.count - 1 }
    }
    private func setHover(_ h: Int?) { if h != hover { hover = h; needsDisplay = true } }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
    }
    override func mouseMoved(with e: NSEvent) { setHover(spot(e)) }
    override func mouseExited(with e: NSEvent) { setHover(nil) }
    override func mouseDown(with e: NSEvent) { setHover(spot(e)) }
    override func mouseUp(with e: NSEvent) { if e.clickCount == 1, let k = spot(e) { onOpen?(parts[spots[k].index].url) } }
}

/// Zeigt ein Bild über die Grafikkarte; Zoomen und Schieben kosten dadurch keine Rechenzeit.
class CanvasView: NSView {
    let pic = CALayer()
    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        pic.minificationFilter = .trilinear
        pic.actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull(), "transform": NSNull()]
        pic.zPosition = -1
        layer!.addSublayer(pic)
        layer!.masksToBounds = true
    }
    required init?(coder: NSCoder) { fatalError() }
    func fit(_ s: CGSize) -> CGFloat { s.width > 0 && s.height > 0 ? min(bounds.width / s.width, bounds.height / s.height) : 1 }
}

final class PreviewView: CanvasView {
    var item: Item?
    func update() {
        CATransaction.begin(); CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        guard let it = item, !it.isDir, let img = PictureStore.shared.get(it)?.image ?? ThumbStore.shared.get(it)?.image else {
            if item == nil || item!.isDir { pic.contents = nil }
            return
        }
        let s = CGSize(width: img.width, height: img.height), f = fit(s)
        pic.contents = img
        pic.bounds = CGRect(x: 0, y: 0, width: s.width * f, height: s.height * f)
        pic.position = CGPoint(x: bounds.midX, y: bounds.midY)
    }
    override func layout() { super.layout(); update() }
}

final class ViewerView: CanvasView {
    private(set) var items: [Item] = []
    private(set) var index = 0
    var onClose: ((Item?) -> Void)?
    var onFolder: ((Bool) -> Void)?          // → ←: Nachbarordner
    var onFolderFlip: ((Bool) -> Void)?      // mit ⌘: über die ganze Ordnerstruktur
    var onDelete: (() -> Void)?
    var onMove: (() -> Void)?
    var onRename: (() -> Void)?
    private let hud = NSTextField(labelWithString: "")
    private var hudOn = true
    private var zoom: CGFloat?           // Bildschirmpunkte je Bildpixel; nil = eingepasst
    private var offset = CGPoint.zero
    private var turns = 0                // Vierteldrehungen, nur Ansicht
    private var direction = 1
    private var wheel: CGFloat = 0
    private var slideTimer: Timer?
    private(set) var note: String?

    override init(frame: NSRect) {
        super.init(frame: frame)
        layer!.backgroundColor = NSColor.black.cgColor
        hud.textColor = .white
        hud.font = .systemFont(ofSize: 12)
        hud.wantsLayer = true
        hud.drawsBackground = true
        hud.backgroundColor = NSColor.black.withAlphaComponent(0.55)
        hud.lineBreakMode = .byTruncatingMiddle
        addSubview(hud)
    }
    required init?(coder: NSCoder) { fatalError() }
    override var acceptsFirstResponder: Bool { true }
    override var isOpaque: Bool { true }

    var current: Item? { items.indices.contains(index) ? items[index] : nil }
    /// Seite im PDF, ab 0; bei Bildern immer 0
    private(set) var page = 0
    var shown: Item? { current?.at(page) }
    private var pageCount: Int { shown.flatMap { PictureStore.shared.get($0)?.pages } ?? current.flatMap { PictureStore.shared.get($0)?.pages } ?? 1 }
    /// Blättert im PDF seitenweise, an dessen Ende (und bei Bildern) zur nächsten Datei.
    func turn(_ d: Int) {
        let p = page + d
        guard p >= 0, p < pageCount else { return step(d) }
        page = p; zoom = nil; offset = .zero; note = nil; direction = d
        prefetch(); update()
    }
    /// Für die Messung: steht das aktuelle Bild in voller Schärfe?
    var isSharp: Bool { shown.map { PictureStore.shared.get($0) != nil && shownKey == $0.key } ?? false }
    private var shownKey = ""

    func open(_ list: [Item], at i: Int) { items = list; direction = 1; go(i) }

    private func go(_ i: Int) {
        guard items.indices.contains(i) else { return }
        index = i; page = 0; zoom = nil; offset = .zero; turns = 0; note = nil
        prefetch()
        update()
    }
    private func prefetch() {
        let d = direction
        let n = items.count
        var near: [Item] = []
        for k in [0, d, 2 * d, 3 * d, -d, 4 * d, 5 * d] where abs(k) < n {      // auch über das Ende hinweg
            let it = items[((index + k) % n + n) % n]
            if !near.contains(where: { $0 === it }) { near.append(it) }
        }
        var list = near
        if let c = current, c.isPDF {
            let n = pageCount
            list = [c.at(page)]
            for p in [page + d, page + 2 * d, page - d] where p >= 0 && p < n { list.append(c.at(p)) }
            list.append(contentsOf: near.dropFirst())
        }
        PictureStore.shared.want(list, full: needsFull)
    }
    private var needsFull: Bool {
        guard let z = zoom, let it = shown, let p = PictureStore.shared.get(it), !p.isFull else { return false }
        return p.full.width * z * (window?.backingScaleFactor ?? 2) > CGFloat(p.image.width) * 1.05
    }
    /// Blättert im Kreis: nach dem letzten Bild kommt wieder das erste.
    func step(_ d: Int) {
        direction = d
        if items.indices.contains(index + d) { return go(index + d) }
        guard items.count > 1 else { return }
        go(d > 0 ? 0 : items.count - 1)
        say(d > 0 ? "Wieder beim ersten Bild   1 / \(items.count)" : "Weiter beim letzten Bild   \(items.count) / \(items.count)")
    }
    /// Nach Löschen oder Verschieben: gleich das nächste Bild zeigen.
    func remove(_ gone: Set<String>) {
        let keep = items.enumerated().filter { !gone.contains($0.element.url.path) }
        if keep.count == items.count { return }
        let i = keep.firstIndex { $0.offset >= index } ?? keep.count - 1
        items = keep.map(\.element)
        if items.isEmpty { close() } else { go(i) }
    }
    /// Umbenannte Dateien austauschen, ohne die Stelle zu verlieren
    func replace(_ new: [String: Item]) {
        guard items.contains(where: { new[$0.url.path] != nil }) else { return }
        let p = page
        items = items.map { new[$0.url.path] ?? $0 }
        page = p; prefetch(); update()
    }
    func say(_ s: String) { note = s; update() }

    func pictureReady(_ it: Item) {
        guard it.key == shown?.key else { return }      // derselbe Ordner kann inzwischen neu gelesen sein
        update()
        if needsFull || (it.isPDF && pageCount > 1) { prefetch() }      // Seitenzahl ist erst jetzt bekannt
    }
    func update() {
        CATransaction.begin(); CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        guard let it = shown else { return }
        let p = PictureStore.shared.get(it)
        let thumb = p == nil ? (it.page == 0 ? ThumbStore.shared.get(it)?.image : nil) : nil
        if let img = p?.image ?? thumb {
            pic.contents = img
            shownKey = p != nil ? it.key : ""
            let size = p?.full ?? CGSize(width: img.width, height: img.height)
            let odd = turns % 2 != 0
            let seen = odd ? CGSize(width: size.height, height: size.width) : size
            // Kleine Bilder nicht über Originalgröße aufblasen, die grobe Vorschau dagegen schon
            let f = zoom ?? (p != nil ? min(fit(seen), max(1, 1 / (window?.backingScaleFactor ?? 1))) : fit(seen))
            pic.bounds = CGRect(x: 0, y: 0, width: size.width * f, height: size.height * f)
            pic.setAffineTransform(CGAffineTransform(rotationAngle: -CGFloat(turns) * .pi / 2))
            let mx = max(0, (seen.width * f - bounds.width) / 2), my = max(0, (seen.height * f - bounds.height) / 2)
            offset.x = min(mx, max(-mx, offset.x)); offset.y = min(my, max(-my, offset.y))
            pic.position = CGPoint(x: bounds.midX + offset.x, y: bounds.midY + offset.y)
            pic.magnificationFilter = f * (window?.backingScaleFactor ?? 1) >= 3 ? .nearest : .linear
        } else {
            pic.contents = nil; shownKey = ""
        }
        hud.isHidden = !hudOn && note == nil
        let state = PictureStore.shared.isBroken(it) ? "Datei nicht lesbar" : (p?.info ?? "")
        hud.stringValue = "  " + (note ?? "\(index + 1) / \(items.count)   \(it.name)   \(state)") + "  "
        hud.sizeToFit()
        hud.frame = NSRect(x: 10, y: 10, width: min(hud.frame.width, bounds.width - 20), height: hud.frame.height)
    }
    override func layout() { super.layout(); update() }

    private var scaleNow: CGFloat {
        guard let it = shown, let p = PictureStore.shared.get(it) else { return 1 }
        return zoom ?? min(1, fit(turns % 2 != 0 ? CGSize(width: p.full.height, height: p.full.width) : p.full))
    }
    func zoomBy(_ f: CGFloat, at pt: CGPoint? = nil) {
        guard let it = shown, PictureStore.shared.get(it) != nil else { return }
        setZoom(min(16, max(0.02, scaleNow * f)), at: pt)
    }
    private func setZoom(_ z: CGFloat, at pt: CGPoint? = nil) {
        let old = scaleNow, p = pt ?? CGPoint(x: bounds.midX, y: bounds.midY)
        let k = z / old, vx = p.x - bounds.midX, vy = p.y - bounds.midY
        offset = CGPoint(x: vx - (vx - offset.x) * k, y: vy - (vy - offset.y) * k)
        zoom = z
        update()
        if needsFull { prefetch() }
    }
    private func toggleZoom(at pt: CGPoint? = nil) {
        if zoom != nil { zoom = nil; offset = .zero; update() } else { setZoom(1 / (window?.backingScaleFactor ?? 1), at: pt) }
    }
    func toggleSlideshow() {
        if slideTimer != nil { stopSlideshow(); say("Diaschau beendet") } else {
            slideTimer = Timer.scheduledTimer(withTimeInterval: 4, repeats: true) { [weak self] _ in self?.step(1) }
            say("Diaschau läuft, S beendet")
        }
    }
    private func stopSlideshow() { slideTimer?.invalidate(); slideTimer = nil }
    func close() { stopSlideshow(); onClose?(current) }

    override func keyDown(with e: NSEvent) {
        let once = !e.isARepeat
        let mod = e.modifierFlags.contains(.command) || e.modifierFlags.contains(.control)
        switch e.keyCode {
        case 117: if once { onDelete?() }
        case 51 where e.modifierFlags.contains(.command): if once { onDelete?() }
        case 125, 121: if mod { onFolderFlip?(true) } else { turn(1) }
        case 126, 116: if mod { onFolderFlip?(false) } else { turn(-1) }
        case 124: if once { (mod ? onFolderFlip : onFolder)?(true) }
        case 123: if once { (mod ? onFolderFlip : onFolder)?(false) }
        case 49: step(1)
        case 51: step(-1)
        case 115: direction = 1; go(0)
        case 119: direction = -1; go(items.count - 1)
        case 53, 36, 76: close()
        default:
            guard !mod else { return super.keyDown(with: e) }
            switch e.charactersIgnoringModifiers?.lowercased() {
            case "+", "=": zoomBy(1.25)
            case "-": zoomBy(0.8)
            case "0", "*": zoom = nil; offset = .zero; update()
            case "1", "/": setZoom(1 / (window?.backingScaleFactor ?? 1))
            case "f": window?.toggleFullScreen(nil)
            case "i": hudOn.toggle(); note = nil; update()
            case "l": turns -= 1; offset = .zero; update()
            case "r": turns += 1; offset = .zero; update()
            case "v": onMove?()
            case "u": onRename?()
            case "s": toggleSlideshow()
            default: super.keyDown(with: e)
            }
        }
    }
    override func scrollWheel(with e: NSEvent) {
        let p = convert(e.locationInWindow, from: nil)
        if e.modifierFlags.contains(.command) || e.modifierFlags.contains(.control) {
            zoomBy(e.scrollingDeltaY > 0 ? 1.12 : (e.scrollingDeltaY < 0 ? 0.89 : 1), at: p); return
        }
        if zoom != nil {
            let k: CGFloat = e.hasPreciseScrollingDeltas ? 1 : 12
            offset.x += e.scrollingDeltaX * k; offset.y -= e.scrollingDeltaY * k
            update(); return
        }
        if e.hasPreciseScrollingDeltas {        // Trackpad, Magic Mouse: eine Wischbewegung = ein Bild
            if e.momentumPhase != [] { return }
            if e.phase == .began { wheel = 0 }
            let before = wheel
            let sideways = abs(e.scrollingDeltaX) > abs(e.scrollingDeltaY)
            wheel += sideways ? e.scrollingDeltaX : e.scrollingDeltaY
            if Int(before / 60) != Int(wheel / 60) { sideways ? step(wheel < before ? 1 : -1) : turn(wheel < before ? 1 : -1) }
        } else if e.scrollingDeltaY != 0 { turn(e.scrollingDeltaY < 0 ? 1 : -1) }
    }
    override func magnify(with e: NSEvent) { zoomBy(1 + e.magnification, at: convert(e.locationInWindow, from: nil)) }
    private var dragged = false
    override func mouseDown(with e: NSEvent) {
        window?.makeFirstResponder(self)
        dragged = false
        if e.clickCount == 2 { toggleZoom(at: convert(e.locationInWindow, from: nil)) }
    }
    override func mouseDragged(with e: NSEvent) {
        guard zoom != nil else { return }
        dragged = true
        offset.x += e.deltaX; offset.y -= e.deltaY
        update()
    }
}
