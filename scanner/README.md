# Scanner

Eigener Dokumenten-Scanner als Web-App (PWA), läuft komplett auf dem Handy – keine Cloud, kein Konto.

- Foto aufnehmen oder importieren, Blatt wird automatisch erkannt und entzerrt (Ecken von Hand nachziehbar, mit Lupe).
- Filter: Verbessert, Graustufen, S/W, Original. Mehrere Seiten pro Dokument.
- Texterkennung (Tesseract, Deutsch) lokal im Browser: PDFs sind durchsuchbar, die Übersicht durchsucht auch den Text.
- Dateiname nach `YYYYMMDD_Titel_Betrag.pdf`, Datum/Titel/Betrag werden aus dem Beleg vorgeschlagen (München → `MUC`, Leipzig → `LPZ`).
- Unterschrift einmal hinterlegen (zeichnen oder von Papier fotografieren, Hintergrund wird entfernt). Die App sucht Felder wie „Unterschrift …“ und „Ort, Datum“ und setzt beides als Vorschlag, den man verschieben kann.
- PDFs öffnen (z. B. aus Mail über „In Dateien sichern“), Unterschrift wird ins Original-PDF gestempelt (Text bleibt erhalten).
- Kategorien per Stichwort, lernt Korrekturen je Absender; Filter in der Übersicht.
- Optional Upload nach Google Drive (`drive.file`-Zugriff, Ordner `Scanner/<Kategorie>`), Client-ID in den Einstellungen oder `config.js`.
- Löschen: Dokument in der Übersicht nach links wischen, dann auf den roten Knopf tippen. Von der App hochgeladene Dateien landen dabei auch in Google Drive im Papierkorb; ohne Verbindung wird nichts gelöscht.
- Teilen über das Teilen-Menü (z. B. „In Dateien sichern“, Mail, Google Drive).

Bibliotheken liegen in `vendor/` (tesseract.js 5, tesseract.js-core, deu.traineddata, pdf-lib, pdf.js 3.11 legacy), damit nichts von fremden Servern geladen wird.

## Lokale KI-Benennung (Test)

Einstellungen → „Lokale KI-Benennung (Test)“. Ein kleines Sprachmodell (Qwen 2.5 über WebLLM, `vendor/webllm/`) läuft per WebGPU im Browser (iPhone ab iOS 26) in `ai-worker.js` und liest aus dem OCR-Text Datum, Aussteller, Inhalt, Sitz (MUC/LPZ) und Bruttobetrag nach dem Schema `YYYYMMDD_Titel_Betrag.pdf`. `ai.js` prüft die Antwort gegen den Text (Datum und Betrag müssen dort vorkommen) und fällt sonst auf die Regel-Erkennung in `ocr.js` zurück. Gelernte Titel je Absender haben Vorrang. Fremdwährung wird zum EZB-Kurs des Belegdatums umgerechnet (frankfurter.app). Das Modell wird einmalig von Hugging Face geladen und im Browser-Cache (`webllm/*`) gehalten; „Modell löschen“ gibt den Platz frei. Ausschalten = bisheriges Verhalten.

## Dauerhafte Google-Anmeldung

Ohne Hilfe vom Server gibt Google einer Web-App nur Zugriffs-Tokens für 1 Stunde. Die Supabase-Funktion `supabase/functions/google-token` (Secret `GOOGLE_CLIENT_SECRET`, JWT-Prüfung aus) tauscht den Anmeldecode einmalig gegen ein Refresh-Token; danach holt `drive.js` neue Tokens still im Hintergrund. Ist die Funktion nicht erreichbar, läuft die bisherige stündliche Anmeldung. Gespeichert wird immer zuerst auf dem Gerät; Wartendes wird beim Start, beim Zurückkehren in die App und bei Netz automatisch hochgeladen. Voraussetzung: OAuth-Zustimmungsbildschirm in der Google Cloud Console auf „In Produktion“ (im Testmodus verfallen Freigaben nach 7 Tagen).
