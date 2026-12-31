import AppKit

final class Node {
    let url: URL
    let title: String
    let connect: String?       // smb://…, wenn die Freigabe gerade nicht verbunden ist
    let network: Bool
    var bin = false            // Papierkorb der Freigabe
    var kids: [Node]?
    var waiting: [() -> Void] = []
    var loading = false
    init(_ u: URL, _ t: String, connect: String? = nil, network: Bool = false) { url = u; title = t; self.connect = connect; self.network = network }
}

/// Ordnerbaum. Unterordner werden erst beim Aufklappen und immer im Hintergrund gelesen.
final class TreeController: NSObject, NSOutlineViewDataSource, NSOutlineViewDelegate, NSMenuDelegate {
    let view = NSOutlineView()
    private(set) var roots: [Node] = []
    private var bins: [FileOps.Bin] = []
    func show(_ b: [FileOps.Bin]) { bins = b; reloadRoots() }
    var onPick: ((URL) -> Void)?
    var onDrop: ((URL) -> Void)?
    var onRename: ((URL) -> Void)?
    var onConnect: ((String) -> Void)?
    private var silent = false
    private let queue = DispatchQueue(label: "tree", qos: .userInitiated, attributes: .concurrent)

    override init() {
        super.init()
        let c = NSTableColumn(identifier: .init("n"))
        view.addTableColumn(c)
        view.outlineTableColumn = c
        view.headerView = nil
        view.rowSizeStyle = .default
        view.style = .sourceList
        view.dataSource = self
        view.delegate = self
        view.autosaveExpandedItems = false
        view.registerForDraggedTypes([.fileURL])
        let m = NSMenu()
        m.delegate = self
        view.menu = m
        reloadRoots()
    }
    func menuNeedsUpdate(_ m: NSMenu) {
        m.removeAllItems()
        guard let n = view.item(atRow: view.clickedRow) as? Node, !roots.contains(where: { $0 === n }) else { return }
        m.addItem(withTitle: "Ordner umbenennen", action: #selector(renameClicked), keyEquivalent: "").target = self
    }
    @objc private func renameClicked() { if let n = view.item(atRow: view.clickedRow) as? Node { onRename?(n.url) } }
    /// Freigaben merken, damit sie auch getrennt im Baum stehen und sich mit einem Klick verbinden lassen.
    func reloadRoots() {
        let home = FileManager.default.homeDirectoryForCurrentUser
        var r = [Node(home, "Benutzerordner"), Node(home.appendingPathComponent("Pictures"), "Bilder")]
        var saved = UserDefaults.standard.dictionary(forKey: "shares") as? [String: String] ?? [:]
        let vols = FS.volumes()
        for v in vols {
            let u = URL(fileURLWithPath: v.path)
            r.append(Node(u, v.path == "/" ? "Macintosh HD" : u.lastPathComponent, network: v.isNetwork))
            for b in bins where b.volume.path == v.path && b.files > 0 {
                let n = Node(b.url, "Papierkorb \(v.path == "/" ? "Mac" : u.lastPathComponent)  (\(b.files) · \(ByteCountFormatter.string(fromByteCount: b.bytes, countStyle: .file)))", network: true)
                n.bin = true; n.kids = []
                r.append(n)
            }
            if v.isNetwork, v.source.hasPrefix("//") { saved[v.path] = "smb:" + v.source }
        }
        UserDefaults.standard.set(saved, forKey: "shares")
        for (p, s) in saved.sorted(by: { $0.key < $1.key }) where !vols.contains(where: { $0.path == p }) {
            r.append(Node(URL(fileURLWithPath: p), (p as NSString).lastPathComponent + " (nicht verbunden)", connect: s, network: true))
        }
        // Bereits gelesene Zweige behalten
        let new = r.map { n in roots.first { $0.url == n.url && $0.title == n.title } ?? n }
        if new.count == roots.count, zip(new, roots).allSatisfy({ $0 === $1 }) { return }
        roots = new
        let sel = (view.item(atRow: view.selectedRow) as? Node)?.url
        silent = true
        view.reloadData()
        silent = false
        if let sel { reveal(sel) }
    }
    private func load(_ n: Node, _ done: @escaping () -> Void = {}) {
        if n.kids != nil { return done() }
        n.waiting.append(done)
        if n.loading { return }
        n.loading = true
        queue.async {
            let k = ((try? FS.list(n.url, dirsOnly: true))?.dirs ?? []).map { Node($0.url, $0.name) }
            DispatchQueue.main.async {
                n.kids = k; n.loading = false
                let open = self.view.isItemExpanded(n)
                self.view.reloadItem(n, reloadChildren: true)
                if open { self.view.expandItem(n) }
                let w = n.waiting; n.waiting = []
                w.forEach { $0() }
            }
        }
    }
    /// Ein Ordner heißt jetzt anders: nur diese Zeile austauschen, der Rest bleibt aufgeklappt.
    func renamed(_ old: URL, _ new: URL) {
        func find(_ n: Node) -> Node? {
            guard let k = n.kids else { return nil }
            if k.contains(where: { $0.url.path == old.path }) { return n }
            for c in k where old.path.hasPrefix(c.url.path + "/") { if let f = find(c) { return f } }
            return nil
        }
        for r in roots where !r.bin {
            guard let p = find(r), let i = p.kids?.firstIndex(where: { $0.url.path == old.path }) else { continue }
            p.kids![i] = Node(new, new.lastPathComponent)
            p.kids!.sort { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
            silent = true; view.reloadItem(p, reloadChildren: true); silent = false
        }
    }
    func forget() { roots.forEach { $0.kids = nil }; view.reloadData() }

    /// Klappt den Baum bis zum Ordner auf und markiert ihn, ohne die Navigation erneut auszulösen.
    func reveal(_ u: URL) {
        if let n = view.item(atRow: view.selectedRow) as? Node, n.url.path == u.path { return }
        func inside(_ n: Node) -> Bool { n.url.path == "/" || u.path == n.url.path || u.path.hasPrefix(n.url.path + "/") }
        guard let root = roots.filter({ $0.connect == nil && (!$0.bin || u.path == $0.url.path) && inside($0) }).max(by: { $0.url.path.count < $1.url.path.count }) else { return }
        func walk(_ n: Node) {
            if n.url.path == u.path {
                let row = view.row(forItem: n)
                guard row >= 0 else { return }
                silent = true
                view.selectRowIndexes([row], byExtendingSelection: false)
                silent = false
                view.scrollRowToVisible(row)
                return
            }
            load(n) {
                self.view.expandItem(n)
                if let k = n.kids?.first(where: inside) { walk(k) }
            }
        }
        walk(root)
    }

    func outlineView(_ v: NSOutlineView, numberOfChildrenOfItem i: Any?) -> Int {
        guard let n = i as? Node else { return roots.count }
        if n.kids == nil { load(n) }
        return n.kids?.count ?? 0
    }
    func outlineView(_ v: NSOutlineView, child c: Int, ofItem i: Any?) -> Any { (i as? Node)?.kids?[c] ?? roots[c] }
    func outlineView(_ v: NSOutlineView, isItemExpandable i: Any) -> Bool {
        guard let n = i as? Node, n.connect == nil else { return false }
        return n.kids.map { !$0.isEmpty } ?? true
    }
    func outlineView(_ v: NSOutlineView, validateDrop i: NSDraggingInfo, proposedItem item: Any?, proposedChildIndex c: Int) -> NSDragOperation {
        guard i.draggingSource is GridView, let n = item as? Node, n.connect == nil, !n.bin else { return [] }
        if c != NSOutlineViewDropOnItemIndex { v.setDropItem(n, dropChildIndex: NSOutlineViewDropOnItemIndex) }
        return .move
    }
    func outlineView(_ v: NSOutlineView, acceptDrop i: NSDraggingInfo, item: Any?, childIndex: Int) -> Bool {
        guard i.draggingSource is GridView, let n = item as? Node, n.connect == nil, !n.bin else { return false }
        DispatchQueue.main.async { self.onDrop?(n.url) }
        return true
    }
    func outlineView(_ v: NSOutlineView, viewFor c: NSTableColumn?, item: Any) -> NSView? {
        let id = NSUserInterfaceItemIdentifier("cell")
        let cell = v.makeView(withIdentifier: id, owner: nil) as? NSTableCellView ?? {
            let c = NSTableCellView(); c.identifier = id
            let i = NSImageView(), t = NSTextField(labelWithString: "")
            t.lineBreakMode = .byTruncatingTail
            t.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            for s in [i, t] as [NSView] { s.translatesAutoresizingMaskIntoConstraints = false; c.addSubview(s) }
            c.imageView = i; c.textField = t
            NSLayoutConstraint.activate([
                i.leadingAnchor.constraint(equalTo: c.leadingAnchor, constant: 2), i.centerYAnchor.constraint(equalTo: c.centerYAnchor),
                i.widthAnchor.constraint(equalToConstant: 18), t.leadingAnchor.constraint(equalTo: i.trailingAnchor, constant: 5),
                t.trailingAnchor.constraint(equalTo: c.trailingAnchor, constant: -2), t.centerYAnchor.constraint(equalTo: c.centerYAnchor)])
            return c
        }()
        let n = item as! Node
        cell.textField?.stringValue = n.title
        cell.textField?.textColor = n.connect == nil ? .labelColor : .secondaryLabelColor
        let root = roots.contains { $0 === n }
        let sym = n.bin ? "trash" : !root ? "folder" : n.network ? "externaldrive.connected.to.line.below"
            : n.title == "Benutzerordner" ? "house" : n.title == "Bilder" ? "photo.on.rectangle" : "internaldrive"
        cell.imageView?.image = NSImage(systemSymbolName: sym, accessibilityDescription: nil)
        return cell
    }
    func outlineViewSelectionDidChange(_ n: Notification) {
        guard !silent, let node = view.item(atRow: view.selectedRow) as? Node else { return }
        if let c = node.connect { onConnect?(c) } else { onPick?(node.url) }
    }
}
