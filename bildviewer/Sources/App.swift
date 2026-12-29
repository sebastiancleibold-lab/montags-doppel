import AppKit


final class MainController: NSObject, NSWindowDelegate, NSSplitViewDelegate {
    let window: NSWindow
    let tree = TreeController()
    let grid = GridView()
    let viewer = ViewerView(frame: .zero)
    let preview = PreviewView(frame: .zero)
    private let gridScroll = NSScrollView()
    private let split = NSSplitView(), leftSplit = NSSplitView()
    private let path = NSTextField(labelWithString: ""), status = NSTextField(labelWithString: ""), info = NSTextField(labelWithString: "")
    private let sortBox = NSPopUpButton(), size = NSSlider(), sub = NSButton(checkboxWithTitle: "Mit Unterordnern", target: nil, action: nil)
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
            if !viewer.isHidden, it === viewer.current { viewer.update() }
            if it === preview.item { preview.update() }
        }
        PictureStore.shared.onReady = { [unowned self] it in
            if !viewer.isHidden { viewer.pictureReady(it) }
            if it === preview.item { preview.update(); showInfo() }
        }
        let nc = NSWorkspace.shared.notificationCenter
        nc.addObserver(forName: NSWorkspace.didMountNotification, object: nil, queue: .main) { [unowned self] n in
            tree.reloadRoots()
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
        path.lineBreakMode = .byTruncatingHead
        path.font = .systemFont(ofSize: 13, weight: .medium)
        path.setContentCompressionResistancePriority(.init(1), for: .horizontal)
        path.setContentHuggingPriority(.init(1), for: .horizontal)
        let server = NSButton(title: "QNAP …", target: self, action: #selector(connect))
        server.bezelStyle = .texturedRounded; server.toolTip = "Mit einer Freigabe der QNAP verbinden (⌘K)"
        let bar = NSStackView(views: [
            button("chevron.left", "Zurück (⌘[)", #selector(goBack)), button("chevron.right", "Vorwärts (⌘])", #selector(goForth)),
            button("arrow.up", "Übergeordneter Ordner (⌘↑)", #selector(goUp)), path, sub, sortBox, size,
            server])
        bar.edgeInsets = NSEdgeInsets(top: 6, left: 10, bottom: 6, right: 10)

        grid.thumb = size.doubleValue
        grid.onOpen = { [unowned self] it in it.isDir ? go(it.url) : openViewer(it) }
        grid.onUp = { [unowned self] in goUp() }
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
        for v in [bar, split, status, viewer] as [NSView] { v.translatesAutoresizingMaskIntoConstraints = false; root.addSubview(v) }
        viewer.isHidden = true
        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: root.topAnchor), bar.leadingAnchor.constraint(equalTo: root.leadingAnchor), bar.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            split.topAnchor.constraint(equalTo: bar.bottomAnchor), split.leadingAnchor.constraint(equalTo: root.leadingAnchor), split.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            status.topAnchor.constraint(equalTo: split.bottomAnchor, constant: 4), status.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 10),
            status.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -10), status.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -5),
            viewer.topAnchor.constraint(equalTo: root.topAnchor), viewer.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            viewer.leadingAnchor.constraint(equalTo: root.leadingAnchor), viewer.trailingAnchor.constraint(equalTo: root.trailingAnchor)])
        window.contentView = root
        viewer.onClose = { [unowned self] it in closeViewer(it) }
        viewer.onEnd = { [unowned self] f in flip(f) }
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

    private var deep: Bool { sub.state == .on }

    /// open: "" öffnet den Betrachter beim ersten, "\u{0}" beim letzten, sonst beim genannten Bild.
    func go(_ u: URL, history: Bool = true, select: String? = nil, open: String? = nil, known: Listing? = nil) {
        let u = u.standardizedFileURL
        if history, u.path != folder.path { back.append(folder); forth = [] }
        folder = u
        UserDefaults.standard.set(u.path, forKey: "last")
        token += 1
        let t = token
        path.stringValue = u.path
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
                    apply(l, select: keep, open: shown ? nil : open)
                case .failure(let e):
                    listing = Listing(); grid.loading = false; grid.show([], select: -1)
                    status.stringValue = "Ordner nicht lesbar: " + e.localizedDescription
                }
            }
        }
    }
    private func apply(_ l: Listing, select: String?, open: String?) {
        listing = l
        FS.sort(&listing.images, SortMode(rawValue: sortBox.selectedTag()) ?? .name)
        let all = listing.dirs + listing.images
        grid.loading = false
        var i = select.flatMap { n in all.firstIndex { $0.name == n } } ?? 0
        if let o = open, !listing.images.isEmpty {
            i = o == "" ? listing.dirs.count : o == "\u{0}" ? all.count - 1 : (all.firstIndex { $0.name == o } ?? i)
        }
        if select == nil, open == nil, !listing.images.isEmpty, listing.dirs.isEmpty { i = 0 }
        grid.show(all, select: i)
        summary()
        if open != nil, let it = grid.current, !it.isDir { openViewer(it) }
    }
    private func summary() {
        let f = NumberFormatter(); f.numberStyle = .decimal; f.locale = Locale(identifier: "de_DE")
        let n = listing.images.count, d = listing.dirs.count
        let bytes = listing.images.reduce(Int64(0)) { $0 + $1.size }
        var parts: [String] = []
        if n > 0 || d == 0 { parts.append("\(f.string(from: n as NSNumber)!) \(n == 1 ? "Bild" : "Bilder")" + (n > 0 ? " (\(ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)))" : "")) }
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
                    grid.show(listing.images, select: keep.flatMap { k in listing.images.firstIndex { $0.url == k } } ?? 0)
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
    private func flip(_ forward: Bool) {
        guard !deep else { viewer.say(forward ? "Letztes Bild" : "Erstes Bild"); return }
        token += 1
        let t = token, from = folder, inViewer = !viewer.isHidden
        if inViewer { viewer.say(forward ? "Suche nächsten Ordner …" : "Suche vorigen Ordner …") }
        io.async {
            let r = FS.neighbour(of: from, forward: forward) { DispatchQueue.main.sync { t != self.token } }
            DispatchQueue.main.async { [self] in
                guard t == token else { return }
                guard let (u, l) = r else { if inViewer { viewer.say("Kein weiterer Ordner mit Bildern") }; return }
                go(u, open: inViewer ? "" : nil, known: l)
                if inViewer { viewer.say("Ordner: " + u.lastPathComponent + "   (\(l.images.count) Bilder)") }
            }
        }
    }

    // MARK: Betrachter

    func openViewer(_ it: Item) {
        let imgs = listing.images
        guard let i = imgs.firstIndex(where: { $0 === it }) else { return }
        ThumbStore.shared.want(visible: [], ahead: [])      // Leitung frei für das große Bild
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

    // MARK: Aktionen

    @objc func goBack() { if let u = back.popLast() { let from = folder; forth.append(from); go(u, history: false, select: from.lastPathComponent) } }
    @objc func goForth() { if let u = forth.popLast() { back.append(folder); go(u, history: false) } }
    @objc func goUp() { if folder.path != "/" { go(folder.deletingLastPathComponent(), select: folder.lastPathComponent) } }
    @objc func nextFolder() { flip(true) }
    @objc func prevFolder() { flip(false) }
    @objc func resort() { UserDefaults.standard.set(sortBox.selectedTag(), forKey: "sort"); deep ? go(folder) : apply(listing, select: grid.current?.name, open: nil) }
    @objc func resize() { UserDefaults.standard.set(size.doubleValue, forKey: "thumb"); grid.thumb = size.doubleValue }
    @objc func toggleSub() { go(folder); window.makeFirstResponder(grid) }
    @objc func reload() {
        cache = [:]; ThumbStore.shared.forget(); PictureStore.shared.forgetBroken()
        tree.forget(); go(folder, select: grid.current?.name)
    }
    @objc func reveal() {
        let it = viewer.isHidden ? grid.current : viewer.current
        NSWorkspace.shared.activateFileViewerSelecting([it?.url ?? folder])
    }
    @objc func copyFile() {
        guard let it = viewer.isHidden ? grid.current : viewer.current else { return }
        NSPasteboard.general.clearContents(); NSPasteboard.general.writeObjects([it.url as NSURL])
    }
    @objc func openFolder() {
        let p = NSOpenPanel(); p.canChooseDirectories = true; p.canChooseFiles = false
        if p.runModal() == .OK, let u = p.url { go(u) }
    }
    @objc func connect() {
        let a = NSAlert()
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
        let a = NSAlert()
        a.messageText = "Tasten"
        a.informativeText = """
        Übersicht
        Pfeile wählen, Eingabe öffnet, Rücktaste einen Ordner hoch
        ⌘→ / ⌘← nächster / voriger Ordner mit Bildern
        Buchstabe springt zum Namen, ⌘R neu einlesen, ⌘K QNAP

        Bildansicht
        Leertaste, →, Mausrad: nächstes Bild; Rücktaste, ←: voriges
        Nach dem letzten Bild geht es im nächsten Ordner weiter
        ⌘→ / ⌘← nächster / voriger Ordner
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
                       ("Im Finder zeigen", #selector(MainController.reveal), "r", [.command, .shift])])
        add("Bearbeiten", [("Ausschneiden", #selector(NSText.cut(_:)), "x", c), ("Datei kopieren", #selector(MainController.copyFile), "c", c),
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
