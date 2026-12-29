# Sonos-Test für den MP3-Player „Durchklang“

Prüft vor dem Bau der App, ob zwei live gemischte Titel als ein Strom sauber auf den Sonos-Lautsprechern ankommen, und misst die Verzögerung.

    python3 sonos_test.py [Musikordner] [--box IP]

Ohne Angabe wird `/Volumes/Medien/03_MUSIC` gelesen. Es ertönt nichts, bevor im Browser „Strom an Sonos starten“ gedrückt wird. Start mit Lautstärke 12, höchstens 40. Beim Beenden bekommen die Räume Lautstärke, Gruppe und Warteschlange zurück. Übernimmt etwas anderes die Lautsprecher (z. B. die Alarmanlage), endet der Test, ohne sie noch anzufassen.

## Übergänge im Takt

„Art“ schaltet zwischen zwei Übergängen um:

- **Im Takt abgestimmt:** Das Programm erkennt Tempo und Schläge, setzt den neuen Titel auf dem Schlag des laufenden ein, passt sein Tempo um höchstens 8 % an (ohne Tonhöhenänderung, danach in 8 s zurück), wechselt den Bass in der Mitte und macht alle Titel etwa gleich laut. Stille am Anfang wird übersprungen.
- **Einfach überblenden:** Der eine wird leiser, der andere lauter.

Passen zwei Titel nicht zusammen, wird überblendet und die Seite nennt den Grund. Die Takt-Erkennung braucht das Modul `audioop` (Python bis 3.12, unter macOS `/usr/bin/python3`).
