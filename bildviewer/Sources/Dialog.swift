import AppKit

/// Eigener Dialog statt NSAlert: NSAlert holt beim Anlegen das Programmsymbol über einen Systemdienst,
/// und wenn der nicht antwortet, steht die ganze Oberfläche. Bedienung wie gewohnt: erster Knopf rechts
/// und auf der Eingabetaste, „Abbrechen“/„Später“ auf Esc.
final class Dialog: NSObject {
    private final class Panel: NSPanel {
        var esc: (() -> Void)?
        override var canBecomeKey: Bool { true }
        override func cancelOperation(_ s: Any?) { esc?() }
    }
    private let panel = Panel(contentRect: NSRect(x: 0, y: 0, width: 480, height: 160), styleMask: [.titled], backing: .buffered, defer: true)
    private var built = false, modal = false
    private(set) var buttons: [NSButton] = []
    var messageText = "", informativeText = ""
    var accessoryView: NSView?
    var window: NSWindow { panel }

    func addButton(withTitle t: String) {
        let b = NSButton(title: t, target: self, action: #selector(press(_:)))
        b.tag = buttons.count
        if b.tag == 0 { b.keyEquivalent = "\r" } else if t == "Abbrechen" || t == "Später" { b.keyEquivalent = "\u{1b}" }
        buttons.append(b)
    }
    private func build() {
        guard !built else { return }
        built = true
        if buttons.isEmpty { addButton(withTitle: "OK") }
        let cancel = buttons.first { $0.title == "Abbrechen" || $0.title == "Später" } ?? (buttons.count == 1 ? buttons[0] : nil)
        panel.esc = { [weak self] in if let c = cancel { self?.press(c) } }
        let head = NSTextField(wrappingLabelWithString: messageText), text = NSTextField(wrappingLabelWithString: informativeText)
        head.font = .boldSystemFont(ofSize: 14); text.font = .systemFont(ofSize: 12)
        let width: CGFloat = 400
        for l in [head, text] { l.isSelectable = false; l.preferredMaxLayoutWidth = width; l.widthAnchor.constraint(equalToConstant: width).isActive = true }
        var rows: [NSView] = [head, text]
        if let a = accessoryView {
            // Eingabetaste im Textfeld bestätigt; von selbst reicht das Feld sie nicht an den Knopf weiter
            for case let f as NSTextField in [a] + a.subviews where f.isEditable {
                f.target = self; f.action = #selector(enter); f.cell?.sendsActionOnEndEditing = false
            }
            a.translatesAutoresizingMaskIntoConstraints = false
            a.widthAnchor.constraint(equalToConstant: a.frame.width).isActive = true
            a.heightAnchor.constraint(equalToConstant: a.frame.height).isActive = true
            rows.append(a)
        }
        let texts = NSStackView(views: rows)
        texts.orientation = .vertical; texts.alignment = .leading; texts.spacing = 10
        let pic = NSImageView()
        pic.image = MainController.icon; pic.imageScaling = .scaleProportionallyUpOrDown
        pic.widthAnchor.constraint(equalToConstant: 52).isActive = true; pic.heightAnchor.constraint(equalToConstant: 52).isActive = true
        let top = NSStackView(views: [pic, texts])
        top.alignment = .top; top.spacing = 16
        let bar = NSStackView(views: Array(buttons.reversed()))
        bar.spacing = 10
        let all = NSView()
        for v in [top, bar] { v.translatesAutoresizingMaskIntoConstraints = false; all.addSubview(v) }
        NSLayoutConstraint.activate([
            top.topAnchor.constraint(equalTo: all.topAnchor, constant: 20), top.leadingAnchor.constraint(equalTo: all.leadingAnchor, constant: 20),
            top.trailingAnchor.constraint(equalTo: all.trailingAnchor, constant: -20), bar.topAnchor.constraint(equalTo: top.bottomAnchor, constant: 18),
            bar.trailingAnchor.constraint(equalTo: all.trailingAnchor, constant: -20), bar.leadingAnchor.constraint(greaterThanOrEqualTo: all.leadingAnchor, constant: 20),
            bar.bottomAnchor.constraint(equalTo: all.bottomAnchor, constant: -18)])
        panel.contentView = all
        panel.setContentSize(all.fittingSize)
        panel.defaultButtonCell = buttons[0].cell as? NSButtonCell
    }
    private func response(_ i: Int) -> NSApplication.ModalResponse { .init(rawValue: NSApplication.ModalResponse.alertFirstButtonReturn.rawValue + i) }
    @objc private func enter() { press(buttons[0]) }
    @objc private func press(_ b: NSButton) {
        guard b.isEnabled else { return }
        let r = response(b.tag)
        if modal { NSApp.stopModal(withCode: r) } else { panel.sheetParent?.endSheet(panel, returnCode: r) }
    }
    /// Der Abschluss hält den Dialog am Leben, bis er geschlossen ist.
    func beginSheetModal(for w: NSWindow, _ done: ((NSApplication.ModalResponse) -> Void)? = nil) {
        build()
        w.beginSheet(panel) { [self] r in panel.orderOut(nil); done?(r) }
    }
    @discardableResult func runModal() -> NSApplication.ModalResponse {
        build(); modal = true
        panel.center(); panel.makeKeyAndOrderFront(nil)
        defer { panel.orderOut(nil) }
        return NSApp.runModal(for: panel)
    }
}
