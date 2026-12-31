import AppKit


final class MainController: NSObject, NSWindowDelegate, NSSplitViewDelegate {
    let window: NSWindow
    let tree = TreeController()
    let grid = GridView()
    let viewer = ViewerView(frame: .zero)
    let preview = PreviewView(frame: .zero)
    private let gridScroll = NSScrollView()
    private let split = NSSplitView(), leftSplit = NSSplitView()
    let path = PathBar()
    private let status = NSTextField(labelWithString: ""), info = NSTextField(labelWithString: "")
    private let sortBox = NSPopUpButton(), size = NSSlider(), sub = NSButton(checkboxWithTitle: "Mit Unterordnern", target: nil, action: nil)
    private let moveButton = NSButton(title: "Verschieben …  V", target: nil, action: nil), deleteButton = NSButton(title: "Löschen  ⌘⌫", target: nil, action: nil)
    private let shape: NSSegmentedControl = { let s = NSSegmentedControl(); s.segmentCount = 2; s.trackingMode = .selectOne; return s }()
    private(set) var picker: MovePicker?
    private(set) var folder = FileManager.default.homeDirectoryForCurrentUser
    private var listing = Listing()
    private var cache: [String: Listing] = [:]      // schon gelesene Ordner sofort zeigen, dann nachprüfen
    private var back: [URL] = [], forth: [URL] = []
    private var token = 0
    private var previewDelay: DispatchWorkItem?
    private let io = DispatchQueue(label: "list", qos: .userInitiated, attributes: .concurrent)
    private var wantedAfterMount: URL?
    private(set) var listedIn = 0.0

    override init() {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        super.init()
        build()
        ThumbStore.shared.onReady = { [unowned self] it in
            grid.refresh(it)
            if !viewer.isHidden, it.key == viewer.shown?.key { viewer.update() }
            if it.key == preview.item?.key { preview.update() }
        }
        PictureStore.shared.onReady = { [unowned self] it in
            if !viewer.isHidden { viewer.pictureReady(it) }
            if it.key == preview.item?.key { preview.update(); showInfo() }
        }
        let nc = NSWorkspace.shared.notificationCenter
        nc.addObserver(forName: NSWorkspace.didMountNotification, object: nil, queue: .main) { [unowned self] n in
            tree.reloadRoots()
            countBins(remind: true)
            guard let u = n.userInfo?[NSWorkspace.volumeURLUserInfoKey] as? URL else { return }
            if let w = wantedAfterMount { wantedAfterMount = nil; go(w.path.hasPrefix(u.path) ? w : u); window.makeKeyAndOrderFront(nil) }
        }
        nc.addObserver(forName: NSWorkspace.didUnmountNotification, object: nil, queue: .main) { [unowned self] _ in tree.reloadRoots() }
    }

    private func button(_ sym: String, _ tip: String, _ a: Selector) -> NSButton {
        let b = NSButton(image: NSImage(systemSymbolName: sym, accessibilityDescription: tip) ?? NSImage(), target: self, action: a)
        b.bezelStyle = .texturedRounded; b.toolTip = tip
        return b
    }
    private func build() {
        window.title = "Durchblick"
        window.minSize = NSSize(width: 760, height: 480)
        window.delegate = self
        window.collectionBehavior = [.fullScreenPrimary]
        window.isReleasedWhenClosed = false

        for (t, m) in [("Name", SortMode.name), ("Neueste zuerst", .dateNew), ("Älteste zuerst", .dateOld), ("Größe", .size)] {
            sortBox.addItem(withTitle: t); sortBox.lastItem?.tag = m.rawValue
        }
        sortBox.selectItem(withTag: UserDefaults.standard.integer(forKey: "sort"))
        sortBox.target = self; sortBox.action = #selector(resort)
        size.minValue = 90; size.maxValue = 360
        size.doubleValue = UserDefaults.standard.object(forKey: "thumb") as? Double ?? 170
        size.target = self; size.action = #selector(resize)
        size.widthAnchor.constraint(equalToConstant: 110).isActive = true
        sub.target = self; sub.action = #selector(toggleSub)
        path.onOpen = { [unowned self] u in openAbove(u) }
        path.setContentCompressionResistancePriority(.init(1), for: .horizontal)
        path.setContentHuggingPriority(.init(1), for: .horizontal)
        for (i, tall) in [false, true].enumerated() {
            shape.setImage(Self.tileIcon(tall), forSegment: i)
            shape.setToolTip(tall ? "Kacheln im Hochformat" : "Quadratische Kacheln", forSegment: i)
        }
        shape.selectedSegment = UserDefaults.standard.bool(forKey: "tall") ? 1 : 0
        shape.target = self; shape.action = #selector(reshape)
        grid.tall = shape.selectedSegment == 1
        let server = NSButton(title: "QNAP …", target: self, action: #selector(connect))
        server.bezelStyle = .texturedRounded; server.toolTip = "Mit einer Freigabe der QNAP verbinden (⌘K)"
        let bar = NSStackView(views: [
            button("chevron.left", "Zurück (⌘[)", #selector(goBack)), button("chevron.right", "Vorwärts (⌘])", #selector(goForth)),
            button("arrow.up", "Übergeordneter Ordner (⌘↑)", #selector(goUp)), path, sub, sortBox, shape, size,
            server])
        bar.edgeInsets = NSEdgeInsets(top: 6, left: 10, bottom: 6, right: 10)

        grid.thumb = size.doubleValue
        grid.onOpen = { [unowned self] it in it.isDir ? go(it.url) : openViewer(it) }
        grid.onUp = { [unowned self] in goUp() }
        grid.registerForDraggedTypes([.fileURL])
        grid.onDelete = { [unowned self] in deleteChosen() }
        grid.onMove = { [unowned self] in moveChosen() }
        grid.onRename = { [unowned self] in renameChosen() }
        grid.onNamed = { [unowned self] it, s in rename(it, s) }
        viewer.onRename = { [unowned self] in renameChosen() }
        tree.onRename = { [unowned self] u in
            sub.state = .off
            editAfterLoad = u.lastPathComponent
            go(u.deletingLastPathComponent(), select: u.lastPathComponent)
        }
        grid.onDrop = { [unowned self] u in move(grid.chosen, to: u) }
        viewer.onDelete = { [unowned self] in deleteChosen() }
        viewer.onMove = { [unowned self] in moveChosen() }
        tree.onDrop = { [unowned self] u in move(grid.chosen, to: u) }
        FileOps.shared.onProgress = { [unowned self] n, of in status.stringValue = "\(n) von \(of) Dateien …" }
        grid.onSelect = { [unowned self] in picked($0) }
        gridScroll.documentView = grid
        gridScroll.hasVerticalScroller = true
        gridScroll.contentView.postsBoundsChangedNotifications = true
        gridScroll.postsFrameChangedNotifications = true
        NotificationCenter.default.addObserver(forName: NSView.boundsDidChangeNotification, object: gridScroll.contentView, queue: nil) { [unowned self] _ in grid.visibleChanged() }
        NotificationCenter.default.addObserver(forName: NSView.frameDidChangeNotification, object: gridScroll, queue: nil) { [unowned self] _ in grid.relayout() }

        let treeScroll = NSScrollView()
        treeScroll.documentView = tree.view
        treeScroll.hasVerticalScroller = true
        tree.onPick = { [unowned self] in go($0) }
        tree.onConnect = { [unowned self] in mount($0, then: nil) }

        info.lineBreakMode = .byWordWrapping; info.maximumNumberOfLines = 4
        info.font = .systemFont(ofSize: 11); info.textColor = .secondaryLabelColor
        info.setContentCompressionResistancePriority(.init(1), for: .horizontal)
        let pv = NSStackView(views: [preview, info])
        pv.orientation = .vertical; pv.alignment = .leading; pv.spacing = 6
        pv.edgeInsets = NSEdgeInsets(top: 8, left: 8, bottom: 8, right: 8)
        preview.setContentHuggingPriority(.init(1), for: .vertical)
        preview.widthAnchor.constraint(equalTo: pv.widthAnchor, constant: -16).isActive = true
        preview.heightAnchor.constraint(greaterThanOrEqualToConstant: 80).isActive = true

        leftSplit.isVertical = false; leftSplit.dividerStyle = .thin
        leftSplit.addArrangedSubview(treeScroll); leftSplit.addArrangedSubview(pv)
        split.isVertical = true; split.dividerStyle = .thin; split.delegate = self
        split.addArrangedSubview(leftSplit); split.addArrangedSubview(gridScroll)
        split.setHoldingPriority(.init(260), forSubviewAt: 0)

        status.font = .systemFont(ofSize: 11); status.textColor = .secondaryLabelColor
        status.lineBreakMode = .byTruncatingTail
        status.setContentCompressionResistancePriority(.init(1), for: .horizontal)
        let root = NSView()
        moveButton.target = self; moveButton.action = #selector(footLeft)
        deleteButton.target = self; deleteButton.action = #selector(footRight)
        let foot = NSStackView(views: [status, moveButton, deleteButton])
        for b in [moveButton, deleteButton] { b.bezelStyle = .rounded; b.controlSize = .small; b.font = .systemFont(ofSize: 11); b.refusesFirstResponder = true }
        status.setContentHuggingPriority(.init(1), for: .horizontal)
        for v in [bar, split, foot, viewer] as [NSView] { v.translatesAutoresizingMaskIntoConstraints = false; root.addSubview(v) }
        viewer.isHidden = true
        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: root.topAnchor), bar.leadingAnchor.constraint(equalTo: root.leadingAnchor), bar.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            split.topAnchor.constraint(equalTo: bar.bottomAnchor), split.leadingAnchor.constraint(equalTo: root.leadingAnchor), split.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            foot.topAnchor.constraint(equalTo: split.bottomAnchor, constant: 4), foot.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 10),
            foot.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -10), foot.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -5),
            viewer.topAnchor.constraint(equalTo: root.topAnchor), viewer.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            viewer.leadingAnchor.constraint(equalTo: root.leadingAnchor), viewer.trailingAnchor.constraint(equalTo: root.trailingAnchor)])
        window.contentView = root
        viewer.onClose = { [unowned self] it in closeViewer(it) }
        viewer.onFolder = { [unowned self] f in flip(f, near: true) }
        viewer.onFolderFlip = { [unowned self] f in flip(f) }

        window.setContentSize(NSSize(width: 1280, height: 820))
        window.center()
        window.setFrameAutosaveName("main")
        root.layoutSubtreeIfNeeded()
        split.setPosition(270, ofDividerAt: 0)
        leftSplit.setPosition(leftSplit.bounds.height * 0.6, ofDividerAt: 0)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(grid)
    }
    func splitView(_ s: NSSplitView, constrainMinCoordinate p: CGFloat, ofSubviewAt i: Int) -> CGFloat { 180 }
    func splitView(_ s: NSSplitView, constrainMaxCoordinate p: CGFloat, ofSubviewAt i: Int) -> CGFloat { min(p, 520) }

    // MARK: Ordner

    private var inBin: Bool { FileOps.isInTrash(folder) }
    /// Im Papierkorb immer alles auf einen Blick, sonst nach Häkchen
    private var deep: Bool { sub.state == .on || inBin }

    /// open: "" öffnet den Betrachter beim ersten, "\u{0}" beim letzten, sonst beim genannten Bild.
    func go(_ u: URL, history: Bool = true, select: String? = nil, open: String? = nil, known: Listing? = nil) {
        let u = u.standardizedFileURL
        if history, u.path != folder.path { back.append(folder); forth = [] }
        folder = u
        UserDefaults.standard.set(u.path, forKey: "last")
        token += 1
        let t = token
        path.show(u)
        grid.up = u.path == "/" ? nil : u.deletingLastPathComponent()
        window.title = u.lastPathComponent + " – Durchblick"
        tree.reveal(u)
        if let l = known ?? (deep ? nil : cache[u.path]) { apply(l, select: select, open: open) } else {
            grid.loading = true
            if viewer.isHidden { grid.show([], select: -1); status.stringValue = "Wird gelesen …" }
        }
        let shown = known != nil || (!deep && cache[u.path] != nil)
        let start = CFAbsoluteTimeGetCurrent()
        if deep { return readDeep(u, t) }
        io.async {
            let r = Result { try FS.list(u) }
            DispatchQueue.main.async { [self] in
                guard t == token else { return }
                listedIn = CFAbsoluteTimeGetCurrent() - start
                switch r {
                case .success(let l):
                    cache[u.path] = l
                    // Nach dem Sofort-Zeigen nur neu aufbauen, wenn sich wirklich etwas geändert hat
                    if shown, l.images.map(\.key) == listing.images.map(\.key), l.dirs.map(\.name) == listing.dirs.map(\.name) { return }
                    let keep = shown ? (grid.current?.name) : select
                    apply(l, select: keep, open: shown ? nil : open, keep: shown)
                case .failure(let e):
                    listing = Listing(); grid.loading = false; grid.show([], select: -1)
                    status.stringValue = "Ordner nicht lesbar: " + e.localizedDescription
                }
            }
        }
    }
    private func apply(_ l: Listing, select: String?, open: String?, keep: Bool = false) {
        listing = l
        FS.sort(&listing.images, SortMode(rawValue: sortBox.selectedTag()) ?? .name)
        let all = listing.dirs + listing.images
        grid.loading = false
        var i = select.flatMap { n in all.firstIndex { $0.name == n } } ?? 0
        if let o = open, !listing.images.isEmpty {
            i = o == "" ? listing.dirs.count : o == "\u{0}" ? all.count - 1 : (all.firstIndex { $0.name == o } ?? i)
        }
        defer { if let n = pendingNote { pendingNote = nil; tell(n) } }
        if select == nil, open == nil, !listing.images.isEmpty, listing.dirs.isEmpty { i = 0 }
        grid.show(all, select: i, keep: keep)
        summary()
        if let n = editAfterLoad, grid.current?.name == n { editAfterLoad = nil; window.makeFirstResponder(grid); grid.editName() }
        if open != nil, let it = grid.current, !it.isDir { openViewer(it) }
    }
    private func summary() {
        let c = grid.chosen
        moveButton.title = inBin ? "Zurücklegen" : "Verschieben …  V"
        deleteButton.title = inBin ? "Papierkorb leeren …" : "Löschen  ⌘⌫"
        moveButton.isEnabled = !c.isEmpty; deleteButton.isEnabled = inBin ? !listing.images.isEmpty : !c.isEmpty
        if grid.marks.count > 1 {
            status.stringValue = "\(c.count) \(c.count == 1 ? "Datei" : "Dateien") ausgewählt (\(ByteCountFormatter.string(fromByteCount: c.reduce(0) { $0 + $1.size }, countStyle: .file)))"
            return
        }
        let f = NumberFormatter(); f.numberStyle = .decimal; f.locale = Locale(identifier: "de_DE")
        let n = listing.images.count, d = listing.dirs.count
        let bytes = listing.images.reduce(Int64(0)) { $0 + $1.size }
        var parts: [String] = []
        if n > 0 || d == 0 { parts.append("\(f.string(from: n as NSNumber)!) \(listing.images.contains { $0.isPDF } ? (n == 1 ? "Datei" : "Dateien") : (n == 1 ? "Bild" : "Bilder"))" + (n > 0 ? " (\(ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)))" : "")) }
        if d > 0 { parts.append("\(d) Ordner") }
        status.stringValue = parts.joined(separator: ", ") + "     Eingabetaste öffnet, Rücktaste geht einen Ordner hoch"
    }
    /// Alle Bilder unterhalb des Ordners; erscheint stückweise, während noch gelesen wird.
    private func readDeep(_ root: URL, _ t: Int) {
        grid.loading = true
        io.async {
            var stack = [root], got = Listing(), last = Date()
            func push(_ done: Bool) {
                let snap = got
                DispatchQueue.main.async { [self] in
                    guard t == token else { return }
                    let keep = grid.current?.url
                    listing = snap
                    let m = SortMode(rawValue: sortBox.selectedTag()) ?? .name
                    if m != .name { FS.sort(&listing.images, m) }
                    grid.loading = !done
                    grid.show(listing.images, select: keep.flatMap { k in listing.images.firstIndex { $0.url == k } } ?? 0, keep: true)
                    summary()
                    if !done { status.stringValue = "Liest weiter …  " + status.stringValue }
                }
            }
            while let d = stack.popLast() {
                if DispatchQueue.main.sync(execute: { t != self.token }) { return }
                guard let l = try? FS.list(d) else { continue }
                var imgs = l.images; FS.sort(&imgs, .name)
                got.images += imgs
                stack += l.dirs.reversed().map(\.url)
                if Date().timeIntervalSince(last) > 0.7 { push(false); last = Date() }
            }
            push(true)
        }
    }
    /// near: nur Ordner auf derselben Ebene wie der, in dem die Bildansicht geöffnet wurde (samt Unterordnern);
    /// beim ersten und letzten bleibt die Ansicht stehen. Sonst über die ganze Ordnerstruktur.
    private func flip(_ forward: Bool, near: Bool = false) {
        guard !deep else { viewer.say("Mit Unterordnern sind schon alle Bilder in einer Liste"); return }
        let within = near ? flipRoot : nil
        token += 1
        let t = token, from = folder, inViewer = !viewer.isHidden
        if inViewer { viewer.say(forward ? "Suche nächsten Ordner …" : "Suche vorigen Ordner …") }
        io.async {
            let r = FS.neighbour(of: from, forward: forward, within: within) { DispatchQueue.main.sync { t != self.token } }
            DispatchQueue.main.async { [self] in
                guard t == token else { return }
                guard let (u, l) = r else { if inViewer { viewer.say(near ? (forward ? "Letzter Ordner" : "Erster Ordner") : "Kein weiterer Ordner mit Bildern") }; return }
                if !near { flipRoot = u.deletingLastPathComponent() }
                go(u, open: inViewer ? "" : nil, known: l)
                if inViewer { viewer.say("Ordner: " + u.lastPathComponent + "   (\(l.images.count) Bilder)") }
            }
        }
    }

    // MARK: Betrachter

    private var flipRoot: URL?       // Ebene, auf der → ← die Ordner wechselt
    func openViewer(_ it: Item) {
        let imgs = listing.images
        guard let i = imgs.firstIndex(where: { $0 === it }) else { return }
        ThumbStore.shared.want(visible: [], ahead: [])      // Leitung frei für das große Bild
        if viewer.isHidden { flipRoot = folder.deletingLastPathComponent() }
        viewer.isHidden = false
        viewer.open(imgs, at: i)
        window.makeFirstResponder(viewer)
    }
    private func closeViewer(_ it: Item?) {
        viewer.isHidden = true
        window.makeFirstResponder(grid)
        if let it, let i = grid.items.firstIndex(where: { $0 === it }) { grid.select(i) }
        grid.visibleChanged()
    }
    private func picked(_ it: Item?) {
        preview.item = it
        preview.update(); showInfo()
        if !grid.loading { summary() }
        previewDelay?.cancel()
        guard viewer.isHidden, let it, !it.isDir else { return }
        // Kurz warten: beim schnellen Durchlaufen mit Pfeiltasten nicht jedes Bild laden
        let w = DispatchWorkItem { [weak self] in
            guard let self, self.viewer.isHidden else { return }
            let next = self.grid.items.indices.contains(it.index + 1) ? [self.grid.items[it.index + 1]] : []
            PictureStore.shared.want([it] + next.filter { !$0.isDir })
        }
        previewDelay = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: w)
    }
    private func showInfo() {
        guard let it = preview.item else { info.stringValue = ""; return }
        info.stringValue = it.name + "\n" + (PictureStore.shared.get(it)?.info ?? "")
    }

    // MARK: Verschieben und Löschen

    private var chosen: [Item] { viewer.isHidden ? grid.chosen : viewer.current.map { [$0] } ?? [] }
    /// Solange ein Dialog offen ist, dürfen Tastenkürzel nicht auf die Bilder dahinter wirken.
    static let icon = Bundle.main.url(forResource: "AppIcon", withExtension: "icns").flatMap { NSImage(contentsOf: $0) }
    /// Wird gerade ein Name getippt, gehören ⌘⌫, ⌘Z und ⌘C dem Textfeld.
    private var typing: NSText? { NSApp.keyWindow?.firstResponder as? NSText }
    private var free: Bool { NSApp.modalWindow == nil && window.attachedSheet == nil }
    private func count(_ n: Int) -> String { n == 1 ? "1 Datei" : "\(n) Dateien" }
    private func tell(_ s: String) { status.stringValue = s; if !viewer.isHidden { viewer.say(s) } }

    /// Nimmt die Bilder sofort aus der Ansicht; die Dateien folgen im Hintergrund.
    private func takeOut(_ gone: Set<String>) {
        for d in Set(gone.map { ($0 as NSString).deletingLastPathComponent }) { cache[d]?.images.removeAll { gone.contains($0.url.path) } }
        guard listing.images.contains(where: { gone.contains($0.url.path) }) else { return }
        listing.images.removeAll { gone.contains($0.url.path) }
        let first = grid.items.firstIndex { gone.contains($0.url.path) } ?? 0
        let all = (deep ? [] : listing.dirs) + listing.images
        let at = grid.enclosingScrollView?.contentView.bounds.origin ?? .zero
        grid.show(all, select: min(first, all.count - 1))
        if !viewer.isHidden { viewer.remove(gone) } else {
            grid.scroll(at); grid.scrollToSelection()        // Ausschnitt nicht verspringen lassen
        }
        summary()
    }
    private func finished(_ o: FileOps.Outcome, _ text: String, gone: Bool = true) {
        if gone { takeOut(Set(o.done.map(\.from.path))) }
        if gone { for s in o.done { cache[s.to.deletingLastPathComponent().path] = nil } }
        countBins()
        if !o.done.isEmpty { tell(text + "     ⌘Z macht rückgängig") }
        guard !o.errors.isEmpty else { return }
        cache[folder.path] = nil
        if !viewer.isHidden { viewer.close() }
        go(folder, history: false, select: grid.current?.name)
        let a = Dialog()
        a.messageText = "\(o.errors.count) von \(o.errors.count + o.done.count) Dateien blieben, wo sie waren"
        a.informativeText = o.errors.prefix(6).joined(separator: "\n")
        a.beginSheetModal(for: window)
    }
    func move(_ items: [Item], to dir: URL) {
        let files = items.map(\.url).filter { $0.deletingLastPathComponent().path != dir.path }
        guard !files.isEmpty else { return }
        Targets.use(dir)
        takeOut(Set(files.map(\.path)))
        tell("Verschiebe \(count(files.count)) nach „\(dir.lastPathComponent)“ …")
        FileOps.shared.move(files, to: dir) { [self] o in
            // Ziel gibt es nicht mehr (und das Laufwerk ist da): Ziffer wieder freigeben
            if o.done.isEmpty, !FileManager.default.fileExists(atPath: dir.path), !dir.path.hasPrefix("/Volumes/") || FileOps.volume(of: dir)?.path != "/" { Targets.drop(dir) }
            finished(o, "\(count(o.done.count)) nach „\(dir.lastPathComponent)“ verschoben")
        }
    }
    @objc func deleteChosen() {
        if let t = typing { return t.doCommand(by: #selector(NSResponder.deleteToBeginningOfLine(_:))) }
        guard picker == nil, free else { return }
        let files = chosen.map(\.url)
        guard !files.isEmpty else { return NSSound.beep() }
        if files.contains(where: FileOps.isInTrash) {
            return tell("Liegt schon im Papierkorb. Endgültig löschen: Knopf „Papierkorb leeren …“ unten rechts")
        }
        takeOut(Set(files.map(\.path)))
        tell("Lösche \(count(files.count)) …")
        FileOps.shared.delete(files) { [self] o in finished(o, "\(count(o.done.count)) in den Papierkorb gelegt") }
    }
    @objc func moveChosen() {
        let c = chosen
        guard free else { return }
        guard !c.isEmpty, picker == nil else { return NSSound.beep() }
        let paths = Targets.all
        guard !paths.isEmpty else { return chooseTarget(c) }
        let p = MovePicker(title: "\(count(c.count)) verschieben nach", paths: paths, current: folder.path)
        let back = window.firstResponder
        let end = { [unowned self] in p.removeFromSuperview(); picker = nil; window.makeFirstResponder(back) }
        p.onCancel = end
        p.onPick = { [unowned self] u in end(); if let u { move(c, to: u) } else { chooseTarget(c) } }
        let r = window.contentView!
        p.setFrameOrigin(NSPoint(x: (r.bounds.width - p.frame.width) / 2, y: (r.bounds.height - p.frame.height) / 2))
        p.autoresizingMask = [.minXMargin, .maxXMargin, .minYMargin, .maxYMargin]
        r.addSubview(p)
        picker = p
        window.makeFirstResponder(p)
    }
    private func chooseTarget(_ c: [Item]) {
        let p = NSOpenPanel()
        p.canChooseDirectories = true; p.canChooseFiles = false; p.canCreateDirectories = true
        p.prompt = "Hierher verschieben"; p.message = "\(count(c.count)) verschieben"
        p.directoryURL = folder.deletingLastPathComponent()
        p.beginSheetModal(for: window) { [self] r in if r == .OK, let u = p.url { move(c, to: u.standardizedFileURL) } }
    }
    @objc func undoLast() {
        if let t = typing { t.undoManager?.undo(); return }
        guard free else { return }
        guard FileOps.shared.pending == 0 else { return tell("Einen Moment, die letzte Aktion läuft noch") }
        guard FileOps.shared.canUndo else { return tell("Nichts rückgängig zu machen") }
        FileOps.shared.undo { [self] o in
            let dirs = Set((o.done.map { $0.to } + o.done.map { $0.from }).map { $0.deletingLastPathComponent().path })
            dirs.forEach { cache[$0] = nil }
            followFolders(o)
            ThumbStore.shared.forget(); PictureStore.shared.forgetBroken()
            countBins()
            let note = o.errors.isEmpty ? "\(count(o.done.count)) zurückgelegt" : "Nicht zurückgelegt: " + o.errors[0]
            let back = o.done.first { $0.to.deletingLastPathComponent().path == folder.path }?.to.lastPathComponent
            let big = !viewer.isHidden
            if deep || dirs.contains(folder.path) { pendingNote = note }
            if deep { if big { viewer.close() }; go(folder, history: false) } else if dirs.contains(folder.path) {
                go(folder, history: false, select: back ?? grid.current?.name, open: big ? back : nil)
            }
            tell(note)
        }
    }
    private var pendingNote: String?

    // MARK: Umbenennen

    private var editAfterLoad: String?
    private(set) var dialog: RenameDialog?
    @objc func renameChosen() {
        guard free, picker == nil else { return }
        guard !inBin else { return tell("Im Papierkorb wird nicht umbenannt, erst zurücklegen") }
        if viewer.isHidden, grid.marks.count <= 1 { return grid.editName() }       // auch Ordner
        let c = chosen
        guard !c.isEmpty else { return NSSound.beep() }
        let own = Set(c.map(\.url.path))
        let d = RenameDialog(c, taken: Set(listing.images.filter { !own.contains($0.url.path) }.map { $0.name.lowercased() }))
        dialog = d
        d.run(window) { [self] names in start(Array(zip(c, names))) }
    }
    /// Einzeln, direkt am Namen. Gibt es den Namen schon, bleibt das Feld offen.
    private func rename(_ it: Item, _ stem: String) -> String? {
        let n = Names.full(stem, like: it)
        if let p = Names.problem(stem) { tell(p); return p }
        let dir = it.url.deletingLastPathComponent().path
        if grid.items.contains(where: { $0 !== it && $0.name.lowercased() == n.lowercased() && $0.url.deletingLastPathComponent().path == dir }) {
            let p = "„\(n)“ gibt es hier schon"; tell(p); return p
        }
        start([(it, n)])
        return nil
    }
    private func start(_ jobs: [(Item, String)]) {
        let jobs = jobs.filter { $0.0.name != $0.1 }
        guard !jobs.isEmpty else { return }
        let steps = jobs.map { FileOps.Step(from: $0.0.url, to: $0.0.url.deletingLastPathComponent().appendingPathComponent($0.1)) }
        // Gleich mit neuem Namen zeigen, damit Tabulator und Weiterblättern nicht warten müssen
        relabel(Dictionary(zip(jobs.map(\.0.url.path), steps.map(\.to)), uniquingKeysWith: { a, _ in a }))
        FileOps.shared.rename(steps) { [self] o in
            let asked = Dictionary(steps.map { ($0.from.path, $0.to.path) }, uniquingKeysWith: { a, _ in a })
            followFolders(o)
            if !o.errors.isEmpty || o.done.contains(where: { asked[$0.from.path] != $0.to.path }) { cache = [:]; go(folder, history: false, select: o.done.first?.to.lastPathComponent) }
            finished(o, o.done.count == 1 ? "Umbenannt in „\(o.done[0].to.lastPathComponent)“" : "\(count(o.done.count)) umbenannt", gone: false)
        }
    }
    /// Tauscht Einträge der Ansicht gegen gleiche mit neuem Namen; die Vorschauen ziehen mit um.
    private func relabel(_ new: [String: URL]) {
        func swap(_ it: Item) -> Item {
            guard let u = new[it.url.path] else { return it }
            let i = Item(url: u, isDir: it.isDir, size: it.size, mtime: it.mtime)
            if !it.isDir { ThumbStore.shared.carry(it, to: i) }
            return i
        }
        var map: [String: Item] = [:]
        func all(_ a: [Item]) -> [Item] { a.map { it in let n = swap(it); if n !== it { map[it.url.path] = n }; return n } }
        var l = Listing()
        l.dirs = all(listing.dirs); l.images = all(listing.images)
        FS.sort(&l.dirs, .name)
        if !deep { cache[folder.path] = l }
        let keep = grid.marks.count > 1 || new.count > 1 ? Set(new.values.map(\.lastPathComponent)) : []
        let cur = grid.current.map { map[$0.url.path]?.name ?? $0.name }
        let at = grid.enclosingScrollView?.contentView.bounds.origin ?? .zero
        if deep {
            listing = l
            grid.show(l.images, select: l.images.firstIndex { $0.name == cur } ?? 0)
        } else { apply(l, select: cur, open: nil) }
        if !keep.isEmpty { grid.select(names: keep) }
        if viewer.isHidden { grid.scroll(at); grid.scrollToSelection() } else { viewer.replace(map) }
    }
    /// Umbenannte Ordner in Baum, Verlauf, Zielliste und Rückgängig-Liste nachziehen.
    private func followFolders(_ o: FileOps.Outcome) {
        for s in o.folders {
            let a = s.from.path
            cache = cache.filter { $0.key != a && !$0.key.hasPrefix(a + "/") }
            back = back.map(s.apply); forth = forth.map(s.apply)
            Targets.follow(s.apply)
            tree.renamed(s.from, s.to)
            let here = s.apply(folder)
            if here.path != folder.path { folder = here; go(here, history: false) }
        }
    }

    @objc func footLeft() { inBin ? restoreChosen() : moveChosen() }
    @objc func footRight() { inBin ? emptyTrash() : deleteChosen() }
    private func restoreChosen() {
        let files = chosen.map(\.url)
        guard free, !files.isEmpty else { return }
        takeOut(Set(files.map(\.path)))
        FileOps.shared.restore(files) { [self] o in finished(o, "\(count(o.done.count)) an den alten Platz zurückgelegt") }
    }
    private func size(_ b: Int64) -> String { ByteCountFormatter.string(fromByteCount: b, countStyle: .file) }

    /// Zählt die Papierkörbe im Hintergrund neu; auf Wunsch mit Hinweis auf alte Bilder.
    func countBins(remind: Bool = false) {
        binRemind = binRemind || remind
        if binWaiting { return }           // mehrere Löschungen kurz hintereinander: nur einmal zählen
        binWaiting = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [self] in
            let r = binRemind
            binWaiting = false; binRemind = false; binCount += 1
            let n = binCount
            FileOps.shared.queue.async {            // nach den laufenden Dateiaktionen, damit die Zahl stimmt
                let b = FileOps.bins()
                DispatchQueue.main.async { [self] in
                    guard n == binCount || r else { return }
                    tree.show(b)
                    if r { b.filter { $0.oldFiles > 0 }.forEach(remindOld) }
                }
            }
        }
    }
    private var binWaiting = false, binRemind = false, binCount = 0
    /// Höchstens einmal am Tag je Laufwerk. Gelöscht wird nur auf ausdrücklichen Klick.
    private func remindOld(_ b: FileOps.Bin) {
        let key = "remind " + b.volume.path, d = UserDefaults.standard
        if let last = d.object(forKey: key) as? Date, Calendar.current.isDateInToday(last) { return }
        guard free, viewer.isHidden, picker == nil else { return }
        d.set(Date(), forKey: key)
        let a = Dialog()
        a.messageText = "Alte Dateien im Papierkorb"
        a.informativeText = "\(count(b.oldFiles)) (\(size(b.oldBytes))) liegen seit mindestens 30 Tagen im Papierkorb auf „\(name(b))“. Sollen sie endgültig gelöscht werden? Neuere bleiben liegen."
        a.addButton(withTitle: "Später"); a.addButton(withTitle: "Papierkorb ansehen"); a.addButton(withTitle: "Endgültig löschen")
        a.beginSheetModal(for: window) { [self] r in
            if r == .alertSecondButtonReturn { go(b.url) }
            if r == .alertThirdButtonReturn { destroy(b.oldDays, "\(count(b.oldFiles)) endgültig gelöscht, \(size(b.oldBytes)) frei") }
        }
    }
    private func name(_ b: FileOps.Bin) -> String { b.volume.path == "/" ? "Mac" : (b.volume.path as NSString).lastPathComponent }
    private func destroy(_ dirs: [URL], _ text: String) {
        tell("Papierkorb wird geleert …")
        FileOps.shared.destroy(dirs) { [self] e in
            if inBin { cache = [:]; pendingNote = nil; go(folder, history: false) }
            countBins()
            tell(e.isEmpty ? text : "Nicht ganz geleert: " + e[0])
        }
    }
    @objc func showTrash() {
        let here = FileOps.volume(of: folder)?.path
        io.async {
            let b = FileOps.bins()
            DispatchQueue.main.async { [self] in
                guard let x = b.first(where: { $0.volume.path == here && $0.files > 0 }) ?? b.first(where: { $0.files > 0 }) else { return tell("Der Papierkorb ist leer") }
                tree.show(b); go(x.url)
            }
        }
    }
    @objc func emptyTrash() {
        guard free else { return }
        let here = FileOps.volume(of: folder)?.path
        io.async {
            let all = FileOps.bins()
            DispatchQueue.main.async { [self] in
                guard let b = all.first(where: { $0.volume.path == here && $0.files > 0 }) ?? (inBin ? nil : all.first(where: { $0.files > 0 })) else { return tell("Der Papierkorb ist leer") }
                let a = Dialog()
                a.messageText = "Papierkorb auf „\(name(b))“ leeren?"
                a.informativeText = "\(count(b.files)) (\(size(b.bytes))) werden endgültig gelöscht. Das lässt sich nicht rückgängig machen."
                    + (b.oldFiles > 0 && b.oldFiles < b.files ? " Davon liegen \(b.oldFiles) seit mindestens 30 Tagen darin." : "")
                a.addButton(withTitle: "Abbrechen"); a.addButton(withTitle: "Alles endgültig löschen")
                if b.oldFiles > 0, b.oldFiles < b.files { a.addButton(withTitle: "Nur die alten löschen") }
                a.beginSheetModal(for: window) { [self] r in
                    if r == .alertSecondButtonReturn { destroy([b.url], "Papierkorb geleert, \(size(b.bytes)) frei") }
                    if r == .alertThirdButtonReturn { destroy(b.oldDays, "\(count(b.oldFiles)) endgültig gelöscht, \(size(b.oldBytes)) frei") }
                }
            }
        }
    }

    // MARK: Aktionen

    @objc func goBack() { if let u = back.popLast() { let from = folder; forth.append(from); go(u, history: false, select: from.lastPathComponent) } }
    @objc func goForth() { if let u = forth.popLast() { back.append(folder); go(u, history: false) } }
    /// Eine Ebene des Pfads öffnen; dort ist der Ordner markiert, aus dem man kommt.
    private func openAbove(_ u: URL) {
        let base = u.path == "/" ? "/" : u.path + "/"
        guard folder.path.hasPrefix(base) else { return go(u) }
        go(u, select: folder.path.dropFirst(base.count).split(separator: "/").first.map(String.init))
    }
    @objc func goUp() { if folder.path != "/" { go(folder.deletingLastPathComponent(), select: folder.lastPathComponent) } }
    @objc func nextFolder() { flip(true) }
    @objc func prevFolder() { flip(false) }
    @objc func resort() { UserDefaults.standard.set(sortBox.selectedTag(), forKey: "sort"); deep ? go(folder) : apply(listing, select: grid.current?.name, open: nil) }
    @objc func reshape() { grid.tall = shape.selectedSegment == 1; UserDefaults.standard.set(grid.tall, forKey: "tall") }
    func setTall(_ t: Bool) { shape.selectedSegment = t ? 1 : 0; reshape() }
    private static func tileIcon(_ tall: Bool) -> NSImage {
        let i = NSImage(size: NSSize(width: 16, height: 16), flipped: false) { _ in
            NSColor.black.setStroke()
            let p = NSBezierPath(roundedRect: tall ? NSRect(x: 3.5, y: 1.5, width: 9, height: 13) : NSRect(x: 2.5, y: 2.5, width: 11, height: 11), xRadius: 1.5, yRadius: 1.5)
            p.lineWidth = 1.4; p.stroke()
            return true
        }
        i.isTemplate = true
        return i
    }
    @objc func resize() { UserDefaults.standard.set(size.doubleValue, forKey: "thumb"); grid.thumb = size.doubleValue }
    @objc func toggleSub() { go(folder); window.makeFirstResponder(grid) }
    @objc func reload() {
        countBins(); cache = [:]; ThumbStore.shared.forget(); PictureStore.shared.forgetBroken()
        tree.forget(); go(folder, select: grid.current?.name)
    }
    @objc func reveal() {
        let c = chosen.map(\.url)
        NSWorkspace.shared.activateFileViewerSelecting(c.isEmpty ? [grid.current?.url ?? folder] : c)
    }
    @objc func copyFile() {
        if let t = typing { return t.copy(nil) }
        let c = chosen
        guard !c.isEmpty else { return }
        NSPasteboard.general.clearContents(); NSPasteboard.general.writeObjects(c.map { $0.url as NSURL })
    }
    @objc func openFolder() {
        let p = NSOpenPanel(); p.canChooseDirectories = true; p.canChooseFiles = false
        if p.runModal() == .OK, let u = p.url { go(u) }
    }
    @objc func connect() {
        let a = Dialog()
        a.messageText = "Mit der QNAP verbinden"
        a.informativeText = "Name oder IP-Adresse, auf Wunsch mit Freigabe, z. B. 192.168.178.50/Medien. Benutzer und Passwort fragt macOS selbst ab. Die Freigabe erscheint danach links im Baum und bleibt dort gemerkt."
        let f = NSTextField(frame: NSRect(x: 0, y: 0, width: 300, height: 24))
        f.stringValue = UserDefaults.standard.string(forKey: "server") ?? ""
        a.accessoryView = f
        a.addButton(withTitle: "Verbinden"); a.addButton(withTitle: "Abbrechen")
        a.window.initialFirstResponder = f
        guard a.runModal() == .alertFirstButtonReturn else { return }
        let s = f.stringValue.trimmingCharacters(in: .whitespaces)
        guard !s.isEmpty else { return }
        UserDefaults.standard.set(s, forKey: "server")
        let full = s.contains("://") ? s : "smb://" + s
        mount(URL(string: full) != nil ? full : full.addingPercentEncoding(withAllowedCharacters: .urlFragmentAllowed) ?? full, then: nil)
    }
    func mount(_ smb: String, then: URL?) {
        guard let u = URL(string: smb) else { return }
        wantedAfterMount = then ?? URL(fileURLWithPath: "/Volumes/" + u.lastPathComponent)
        status.stringValue = "Verbinde mit \(u.host ?? smb) …"
        NSWorkspace.shared.open(u)
    }
    /// Zuletzt geöffneter Ordner; liegt er auf einer getrennten Freigabe, wird sie zuerst verbunden.
    func restore() {
        let fallback = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Pictures")
        guard let p = UserDefaults.standard.string(forKey: "last") else { return go(fallback, history: false) }
        let u = URL(fileURLWithPath: p)
        if p.hasPrefix("/Volumes/"), !FS.volumes().contains(where: { $0.path != "/" && (p == $0.path || p.hasPrefix($0.path + "/")) }) {
            go(fallback, history: false)
            let shares = UserDefaults.standard.dictionary(forKey: "shares") as? [String: String] ?? [:]
            if let s = shares.first(where: { p == $0.key || p.hasPrefix($0.key + "/") }) { mount(s.value, then: u) }
            return
        }
        go(u, history: false)
    }
    @objc func help() {
        let a = Dialog()
        a.messageText = "Tasten"
        a.informativeText = """
        Übersicht
        Pfeile wählen, Eingabe öffnet, Rücktaste oder Kachel „…“ einen Ordner hoch
        ⌘→ / ⌘← nächster / voriger Ordner mit Bildern
        ⌘-Klick, ⇧-Klick, ⇧-Pfeile, Rahmen ziehen, ⌘A: mehrere auswählen

        Verschieben und Löschen (überall)
        Papierkorb der QNAP: links im Baum, dort zurücklegen oder leeren
        V, dann Ziffer des Zielordners; oder auf einen Ordner ziehen
        U oder Klick auf den Namen: umbenennen; Tabulator geht zum nächsten
        ⌘⌫ oder Entf: in den Papierkorb, ⌘Z macht rückgängig

        Buchstabe springt zum Namen, ⌘R neu einlesen, ⌘K QNAP

        Bildansicht
        ↓, Leertaste, Mausrad: nächstes Bild; ↑, Rücktaste: voriges
        Nach dem letzten Bild geht es beim ersten weiter
        → / ← nächster / voriger Ordner; beim letzten / ersten bleibt es stehen
        PDF: ↓ ↑ oder Mausrad blättert erst durch die Seiten, Leertaste springt zur nächsten Datei
        + − Zoom, 0 einpassen, 1 Originalgröße, Doppelklick wechselt
        F Vollbild, I Infos, R / L drehen (nur Ansicht), S Diaschau
        Esc oder Eingabe zurück zur Übersicht
        """
        a.runModal()
    }
    func windowWillClose(_ n: Notification) { NSApp.terminate(nil) }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    var main: MainController!
    private var pending: URL?
    func application(_ a: NSApplication, open urls: [URL]) {
        guard let u = urls.first else { return }
        if main == nil { pending = u } else { show(u) }
    }
    private func show(_ u: URL) {
        var d: ObjCBool = false
        FileManager.default.fileExists(atPath: u.path, isDirectory: &d)
        d.boolValue ? main.go(u) : main.go(u.deletingLastPathComponent(), open: u.lastPathComponent)
        main.window.makeKeyAndOrderFront(nil)
    }
    func applicationDidFinishLaunching(_ n: Notification) {
        menu()
        main = MainController()
        NSApp.activate(ignoringOtherApps: true)
        let a = CommandLine.arguments
        if let i = a.firstIndex(of: "--messen"), a.count > i + 2 { Bench(main, a[i + 1], a[i + 2]).start(); return }
        if let u = pending { show(u) } else { main.restore() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.main.countBins(remind: true) }
    }
    /// Beim Beenden laufende Dateiaktionen erst abschließen.
    func applicationShouldTerminate(_ a: NSApplication) -> NSApplication.TerminateReply {
        if FileOps.shared.pending == 0 { return .terminateNow }
        FileOps.shared.queue.async { DispatchQueue.main.async { a.reply(toApplicationShouldTerminate: true) } }
        return .terminateLater
    }
    private func menu() {
        let bar = NSMenu()
        func add(_ title: String, _ items: [(String, Selector?, String, NSEvent.ModifierFlags)]) {
            let m = NSMenu(title: title)
            for (t, s, k, f) in items {
                if t == "-" { m.addItem(.separator()); continue }
                let i = NSMenuItem(title: t, action: s, keyEquivalent: k)
                i.keyEquivalentModifierMask = f
                m.addItem(i)
            }
            let h = NSMenuItem(); h.submenu = m; bar.addItem(h)
        }
        let c: NSEvent.ModifierFlags = .command
        add("Durchblick", [("Über Durchblick", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), "", c), ("-", nil, "", c),
                           ("Durchblick ausblenden", #selector(NSApplication.hide(_:)), "h", c), ("Beenden", #selector(NSApplication.terminate(_:)), "q", c)])
        add("Ablage", [("Ordner öffnen …", #selector(MainController.openFolder), "o", c), ("Mit QNAP verbinden …", #selector(MainController.connect), "k", c),
                       ("-", nil, "", c), ("Verschieben …", #selector(MainController.moveChosen), "", c), ("Umbenennen", #selector(MainController.renameChosen), "", c), ("Löschen", #selector(MainController.deleteChosen), "\u{8}", c),
                       ("Papierkorb der Freigabe zeigen", #selector(MainController.showTrash), "", c), ("Papierkorb der Freigabe leeren …", #selector(MainController.emptyTrash), "", c), ("-", nil, "", c),
                       ("Im Finder zeigen", #selector(MainController.reveal), "r", [.command, .shift])])
        add("Bearbeiten", [("Rückgängig", #selector(MainController.undoLast), "z", c), ("-", nil, "", c), ("Ausschneiden", #selector(NSText.cut(_:)), "x", c), ("Datei kopieren", #selector(MainController.copyFile), "c", c),
                           ("Einsetzen", #selector(NSText.paste(_:)), "v", c), ("Alles auswählen", #selector(NSText.selectAll(_:)), "a", c)])
        let r = String(UnicodeScalar(NSRightArrowFunctionKey)!), l = String(UnicodeScalar(NSLeftArrowFunctionKey)!), u = String(UnicodeScalar(NSUpArrowFunctionKey)!)
        add("Gehe zu", [("Zurück", #selector(MainController.goBack), "[", c), ("Vorwärts", #selector(MainController.goForth), "]", c),
                        ("Übergeordneter Ordner", #selector(MainController.goUp), u, c), ("-", nil, "", c),
                        ("Nächster Ordner mit Bildern", #selector(MainController.nextFolder), r, c), ("Voriger Ordner mit Bildern", #selector(MainController.prevFolder), l, c),
                        ("-", nil, "", c), ("Neu einlesen", #selector(MainController.reload), "r", c)])
        add("Fenster", [("Vollbild", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]), ("Im Dock ablegen", #selector(NSWindow.miniaturize(_:)), "m", c)])
        add("Hilfe", [("Tasten", #selector(MainController.help), "?", c)])
        NSApp.mainMenu = bar
    }
}
