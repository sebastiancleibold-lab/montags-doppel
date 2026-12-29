import AppKit

enum Names {
    static func stem(_ it: Item) -> String { it.isDir ? it.name : (it.name as NSString).deletingPathExtension }
    static func full(_ stem: String, like it: Item) -> String {
        let e = it.isDir ? "" : (it.name as NSString).pathExtension       // Endung samt Schreibweise bleibt
        return e.isEmpty ? stem : stem + "." + e
    }
    /// nil = in Ordnung, sonst ein Satz für den Nutzer
    static func problem(_ s: String) -> String? {
        if s.isEmpty { return "Der Name darf nicht leer sein" }
        if s.contains("/") || s.contains(":") { return "„/“ und „:“ sind in Namen nicht erlaubt" }
        if s.hasPrefix(".") || s.hasPrefix("@") { return "Namen mit „.“ oder „@“ am Anfang würden ausgeblendet" }
        if s.utf8.count > 200 { return "Der Name ist zu lang" }
        return nil
    }
    /// Fortlaufend nummeriert in der angezeigten Reihenfolge. Zusammengehörige Dateien (IMG_1.NEF und IMG_1.JPG)
    /// bekommen dieselbe Nummer. Gibt es die Serie schon, wird hinter ihrer höchsten Nummer fortgesetzt.
    static func series(_ base: String, _ items: [Item], taken: Set<String> = []) -> [String] {
        func key(_ it: Item) -> String { it.url.deletingPathExtension().path.lowercased() }
        var number: [String: Int] = [:]
        for it in items where number[key(it)] == nil { number[key(it)] = number.count + 1 }
        func names(_ start: Int) -> [String] {
            let w = max(2, String(number.count + start - 1).count)
            return items.map { it in
                let n = String(number[key(it)]! + start - 1)
                return full(base + " " + String(repeating: "0", count: max(0, w - n.count)) + n, like: it)
            }
        }
        let first = names(1)
        guard first.contains(where: { taken.contains($0.lowercased()) }) else { return first }
        let head = base.lowercased() + " "
        let used = taken.compactMap { t -> Int? in
            let s = (t as NSString).deletingPathExtension
            return s.hasPrefix(head) ? Int(s.dropFirst(head.count)) : nil
        }
        return names((used.max() ?? 0) + 1)
    }
}

/// Dialog für mehrere Dateien (mit Vorschau) und für die Großansicht.
final class RenameDialog: NSObject, NSTextFieldDelegate {
    private let items: [Item], field = NSTextField(frame: NSRect(x: 0, y: 44, width: 340, height: 24)), hint = NSTextField(wrappingLabelWithString: "")
    private let alert = MainController.alert()
    private let taken: Set<String>
    init(_ i: [Item], taken t: Set<String>) { items = i; taken = t }
    private var names: [String] {
        let s = field.stringValue.trimmingCharacters(in: .whitespaces)
        return items.count == 1 ? [Names.full(s, like: items[0])] : Names.series(s, items, taken: taken)
    }
    func run(_ w: NSWindow, _ done: @escaping ([String]) -> Void) {
        alert.messageText = items.count == 1 ? "Umbenennen" : "\(items.count) Dateien umbenennen"
        alert.informativeText = items.count == 1 ? "Die Endung bleibt erhalten." : "Einen Namen eingeben, nummeriert wird in der angezeigten Reihenfolge."
        field.stringValue = items.count == 1 ? Names.stem(items[0]) : items[0].url.deletingLastPathComponent().lastPathComponent
        field.delegate = self
        hint.frame = NSRect(x: 0, y: 0, width: 340, height: 38)
        hint.font = .systemFont(ofSize: 11); hint.textColor = .secondaryLabelColor
        let v = NSView(frame: NSRect(x: 0, y: 0, width: 340, height: 70))
        v.addSubview(field); v.addSubview(hint)
        alert.accessoryView = v
        alert.addButton(withTitle: "Umbenennen"); alert.addButton(withTitle: "Abbrechen")
        alert.window.initialFirstResponder = field
        update()
        alert.beginSheetModal(for: w) { r in if r == .alertFirstButtonReturn { done(self.names) } }   // hält den Dialog am Leben
    }
    func controlTextDidChange(_ n: Notification) { update() }
    private func update() {
        let p = Names.problem(field.stringValue.trimmingCharacters(in: .whitespaces))
        let n = names
        hint.stringValue = p ?? (n.count == 1 ? n[0] : "\(n[0])   …   \(n[n.count - 1])")
        alert.buttons.first?.isEnabled = p == nil
    }
    func type(_ s: String) { field.stringValue = s; update() }      // für den Selbsttest
}
