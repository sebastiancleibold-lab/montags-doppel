# Durchblick

Schneller Bildviewer für den Mac nach dem Vorbild des alten ACDSee: Ordnerbaum und Vorschau links, Miniaturen rechts, Bild groß mit Eingabetaste oder Doppelklick. Bilder lassen sich einzeln oder mehrfach auswählen, verschieben, umbenennen und löschen.

- Bauen: `./build.sh` (Xcode Command Line Tools genügen) erzeugt `build/Durchblick.app` für Intel und Apple Silicon, ab macOS 11. GitHub Actions baut und testet bei jedem Push auf einem Arbeitszweig.
- Selbsttest mit Messung: `Durchblick --messen <Bilderordner> <Ausgabeordner>`. `DURCHBLICK_SIM_MBPS` und `DURCHBLICK_SIM_MS` stellen ein Netzlaufwerk nach.

## Warum es schnell ist
- Ordner werden im Hintergrund in einem Rutsch gelesen; schon besuchte erscheinen sofort und werden dann nachgeprüft.
- Vorschauen: erst das Mini-Bild der Kamera aus den ersten 96 KB, dann die scharfe Fassung. Fertige liegen in `~/Library/Caches/de.leibold.durchblick` (höchstens 2 GB).
- Die nächsten fünf Bilder und das vorige werden in Bildschirmgröße vorausgeladen, die volle Auflösung erst beim Zoomen.
- Bei jedem Scrollen oder Blättern wird die Warteliste ersetzt, Überholtes wird nicht mehr begonnen.

## Formate
- Alles, was macOS lesen kann: JPEG, HEIC, PNG, TIFF, GIF, WebP, PSD (Gesamtbild) und Kamera-Rohdaten. Aus NEF, DNG usw. wird gezielt das eingebettete JPEG gelesen (`Raw.swift`).
- PDF (`Pdf.swift`): ↓ ↑ blättert Seiten und danach zur nächsten Datei, Leertaste und Rücktaste wechseln sofort die Datei.

## Verschieben und Löschen
- Überschreibt nie: Bei gleichem Namen am Ziel wird „ (2)“ angehängt. ⌘Z macht rückgängig, solange die App läuft.
- Löschen nutzt den Mac-Papierkorb. Auf Netzlaufwerken gibt es ihn nicht, dort wandert die Datei nach `@Durchblick-Papierkorb/<Datum>/<alter Pfad>` auf derselben Freigabe.
- Dieser Papierkorb steht im Baum, dort kann man zurücklegen oder leeren. Beim Start erinnert die App höchstens einmal täglich an Bilder, die seit mindestens 30 Tagen darin liegen. Endgültig gelöscht wird nur nach Rückfrage.
- Ordner lassen sich bewusst nicht verschieben oder löschen.

## Umbenennen
- U, F2 oder Klick auf den Namen einer ausgewählten Kachel: Name an Ort und Stelle ändern, Eingabe bestätigt, Tabulator geht zum nächsten, Esc bricht ab. Die Endung bleibt erhalten.
- Mehrere Dateien: ein Name plus laufende Nummer, mit Vorschau. Zusammengehörige Dateien (NEF und JPG) bekommen dieselbe Nummer.
- Ordner auch per Rechtsklick im Baum. Vorhandene Namen werden nie überschrieben, ⌘Z macht rückgängig.

## Eine Ebene höher
- Erste Kachel „…“ (ein Klick), Rücktaste, ⌘↑ oder ein Teil der Pfadzeile oben. Ausgewählte Dateien lassen sich auf die Kachel ziehen und landen dann im übergeordneten Ordner.

## Pfeiltasten in der Bildansicht
- ↓ ↑ blättert im Ordner im Kreis. → ← wechselt zum nächsten oder vorigen Ordner auf derselben Ebene (samt Unterordnern), beim ersten und letzten bleibt die Ansicht stehen. ⌘→ ⌘← geht über die ganze Ordnerstruktur.

## Kacheln
- Umschalter quadratisch oder Hochformat, für Bilder und PDF. Vorschauen sind immer unbeschnitten, die Wahl bleibt gespeichert.
