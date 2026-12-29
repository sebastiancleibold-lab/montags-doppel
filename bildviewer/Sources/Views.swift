import AppKit

/// Vorschau-Raster. Zeichnet nur sichtbare Zellen selbst, bleibt daher auch bei Zehntausenden Bildern flüssig.
final class GridView: NSView {
    var items: [Item] = [] { didSet { for (i, it) in items.enumerated() { it.index = i } } }
    private(set) var selected = -1
    var thumb: CGFloat = 170 { didSet { relayout(); scrollToSelection() } }
    var onOpen: ((Item) -> Void)?
    var onSelect: ((Item?) -> Void)?
    var onUp: (() -> Void)?
    var onFolderFlip: ((Bool) -> Void)?
    var loading = true
    private var cols = 1
    private var cell: NSSize { NSSize(width: thumb + 16, height: thumb + 34) }
    private var left: CGFloat = 0
    private var lastTop: CGFloat = 0

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func becomeFirstResponder() -> Bool { needsDisplay = true; return true }
    override func resignFirstResponder() -> Bool { needsDisplay = true; return true }

    func show(_ list: [Item], select: Int) {
        items = list
        selected = list.indices.contains(select) ? select : (list.isEmpty ? -1 : 0)
        relayout()
        if selected <= 0 { enclosingScrollView?.contentView.scroll(to: .zero) } else { scrollToSelection() }
        enclosingScrollView.map { $0.reflectScrolledClipView($0.contentView) }
        needsDisplay = true
        visibleChanged()
        onSelect?(current)
    }
    var current: Item? { items.indices.contains(selected) ? items[selected] : nil }

    func relayout() {
        guard let sv = enclosingScrollView else { return }
        let w = sv.contentSize.width
        cols = max(1, Int(w / cell.width))
        left = max(0, (w - CGFloat(cols) * cell.width) / 2)
        let rows = (items.count + cols - 1) / cols
        setFrameSize(NSSize(width: w, height: max(sv.contentSize.height, CGFloat(rows) * cell.height + 8)))
        needsDisplay = true
        visibleChanged()
    }
    func rect(_ i: Int) -> NSRect {
        NSRect(x: left + CGFloat(i % cols) * cell.width, y: 4 + CGFloat(i / cols) * cell.height, width: cell.width, height: cell.height)
    }
    private func range(_ r: NSRect) -> Range<Int> {
        let a = max(0, Int((r.minY - 4) / cell.height)) * cols
        let b = (max(0, Int((r.maxY - 4) / cell.height)) + 1) * cols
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
        if items.indices.contains(it.index), items[it.index] === it { setNeedsDisplay(rect(it.index)) }
    }

    override func draw(_ dirty: NSRect) {
        guard let c = NSGraphicsContext.current?.cgContext else { return }
        NSColor.textBackgroundColor.setFill(); dirty.fill()
        if items.isEmpty {
            let s = loading ? "Wird gelesen …" : "Keine Bilder in diesem Ordner"
            (s as NSString).draw(at: NSPoint(x: 24, y: 24), withAttributes: [.font: NSFont.systemFont(ofSize: 14), .foregroundColor: NSColor.secondaryLabelColor])
            return
        }
        let focus = window?.firstResponder === self
        let ps = NSMutableParagraphStyle(); ps.alignment = .center; ps.lineBreakMode = .byTruncatingMiddle
        for i in range(dirty) {
            let it = items[i], r = rect(i), sel = i == selected
            if sel {
                (focus ? NSColor.controlAccentColor : NSColor.unemphasizedSelectedContentBackgroundColor).setFill()
                NSBezierPath(roundedRect: r.insetBy(dx: 2, dy: 2), xRadius: 7, yRadius: 7).fill()
            }
            let box = NSRect(x: r.minX + 8, y: r.minY + 8, width: thumb, height: thumb)
            if it.isDir {
                let s = thumb * 0.62
                Self.folder.draw(in: NSRect(x: box.midX - s / 2, y: box.midY - s / 2, width: s, height: s),
                                 from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            } else if let t = ThumbStore.shared.get(it) {
                if let img = t.image {
                    let f = min(box.width / CGFloat(img.width), box.height / CGFloat(img.height))
                    let w = CGFloat(img.width) * f, h = CGFloat(img.height) * f
                    let d = NSRect(x: box.midX - w / 2, y: box.midY - h / 2, width: w, height: h)
                    c.saveGState()
                    c.interpolationQuality = .medium
                    c.translateBy(x: d.minX, y: d.maxY); c.scaleBy(x: 1, y: -1)
                    c.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
                    c.restoreGState()
                } else {
                    ("nicht lesbar" as NSString).draw(in: box.insetBy(dx: 0, dy: thumb / 2 - 8), withAttributes: [
                        .font: NSFont.systemFont(ofSize: 11), .foregroundColor: NSColor.tertiaryLabelColor, .paragraphStyle: ps])
                }
            } else {
                NSColor.quaternaryLabelColor.setFill()
                box.insetBy(dx: thumb * 0.08, dy: thumb * 0.2).fill()
            }
            (it.name as NSString).draw(in: NSRect(x: r.minX + 6, y: box.maxY + 4, width: r.width - 12, height: 16), withAttributes: [
                .font: NSFont.systemFont(ofSize: 11), .paragraphStyle: ps,
                .foregroundColor: sel && focus ? NSColor.alternateSelectedControlTextColor : NSColor.labelColor])
        }
    }
    private static let folder = NSWorkspace.shared.icon(for: .folder)

    func select(_ i: Int) {
        guard !items.isEmpty else { return }
        let n = min(max(0, i), items.count - 1)
        if selected >= 0 { setNeedsDisplay(rect(selected)) }
        selected = n
        setNeedsDisplay(rect(n))
        scrollToSelection()
        onSelect?(current)
    }
    func scrollToSelection() { if selected >= 0 { scrollToVisible(rect(selected).insetBy(dx: 0, dy: -4)) } }

    override func mouseDown(with e: NSEvent) {
        window?.makeFirstResponder(self)
        let p = convert(e.locationInWindow, from: nil)
        guard let i = range(NSRect(x: 0, y: p.y, width: 1, height: 1)).first(where: { rect($0).contains(p) }) else { return }
        select(i)
        if e.clickCount == 2, let it = current { onOpen?(it) }
    }
    override func keyDown(with e: NSEvent) {
        let page = max(1, Int(visibleRect.height / cell.height)) * cols
        let cmd = e.modifierFlags.contains(.command)
        switch e.keyCode {
        case 123: select(selected - 1)
        case 124: select(selected + 1)
        case 125: if selected + cols < items.count || (selected / cols) < (items.count - 1) / cols { select(selected + cols) }
        case 126: if cmd { onUp?() } else if selected - cols >= 0 { select(selected - cols) }
        case 116: select(selected - page)
        case 121: select(selected + page)
        case 115: select(0)
        case 119: select(items.count - 1)
        case 36, 76, 49: if let it = current { onOpen?(it) }
        case 51: onUp?()
        default:
            // Namen antippen springt zum ersten passenden Eintrag
            if !cmd, let ch = e.charactersIgnoringModifiers, ch.count == 1, ch.first!.isLetter || ch.first!.isNumber,
               let i = items.firstIndex(where: { $0.name.lowercased().hasPrefix(ch.lowercased()) }) { select(i) } else { super.keyDown(with: e) }
        }
    }
}

/// Zeigt ein Bild über die Grafikkarte; Zoomen und Schieben kosten dadurch keine Rechenzeit.
final class CanvasView: NSView {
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
    var onEnd: ((Bool) -> Void)?
    var onFolderFlip: ((Bool) -> Void)?
    private let hud = NSTextField(labelWithString: "")
    private var hudOn = true
    private var zoom: CGFloat?           // Bildschirmpunkte je Bildpixel; nil = eingepasst
    private var offset = CGPoint.zero
    private var turns = 0                // Vierteldrehungen, nur Ansicht
    private var direction = 1
    private var wheel: CGFloat = 0
    private var slideTimer: Timer?
    private var note: String?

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
    /// Für die Messung: steht das aktuelle Bild in voller Schärfe?
    var isSharp: Bool { current.map { PictureStore.shared.get($0) != nil && shownKey == $0.key } ?? false }
    private var shownKey = ""

    func open(_ list: [Item], at i: Int) { items = list; direction = 1; go(i) }

    private func go(_ i: Int) {
        guard items.indices.contains(i) else { return }
        index = i; zoom = nil; offset = .zero; turns = 0; note = nil
        prefetch()
        update()
    }
    private func prefetch() {
        let d = direction
        let near = [0, d, 2 * d, 3 * d, -d, 4 * d, 5 * d].map { index + $0 }.filter(items.indices.contains).map { items[$0] }
        PictureStore.shared.want(near, full: needsFull)
    }
    private var needsFull: Bool {
        guard let z = zoom, let it = current, let p = PictureStore.shared.get(it), !p.isFull else { return false }
        return p.full.width * z * (window?.backingScaleFactor ?? 2) > CGFloat(p.image.width) * 1.05
    }
    func step(_ d: Int, crossing: Bool = true) {
        direction = d
        if items.indices.contains(index + d) { go(index + d) } else if crossing { onEnd?(d > 0) }
    }
    func say(_ s: String) { note = s; update() }

    func pictureReady(_ it: Item) {
        if it === current { update(); if needsFull { prefetch() } }
    }
    func update() {
        CATransaction.begin(); CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        guard let it = current else { return }
        let p = PictureStore.shared.get(it)
        let thumb = p == nil ? ThumbStore.shared.get(it)?.image : nil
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
        guard let it = current, let p = PictureStore.shared.get(it) else { return 1 }
        return zoom ?? min(1, fit(turns % 2 != 0 ? CGSize(width: p.full.height, height: p.full.width) : p.full))
    }
    func zoomBy(_ f: CGFloat, at pt: CGPoint? = nil) {
        guard let it = current, PictureStore.shared.get(it) != nil else { return }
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
        let cross = !e.isARepeat
        let mod = e.modifierFlags.contains(.command) || e.modifierFlags.contains(.control)
        switch e.keyCode {
        case 124, 121, 49, 125: if mod { onFolderFlip?(true) } else { step(1, crossing: cross) }
        case 123, 116, 51, 126: if mod { onFolderFlip?(false) } else { step(-1, crossing: cross) }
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
            wheel += abs(e.scrollingDeltaX) > abs(e.scrollingDeltaY) ? e.scrollingDeltaX : e.scrollingDeltaY
            if Int(before / 60) != Int(wheel / 60) { step(wheel < before ? 1 : -1, crossing: false) }
        } else if e.scrollingDeltaY != 0 { step(e.scrollingDeltaY < 0 ? 1 : -1, crossing: false) }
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
