# Sonos-Test für den MP3-Player „Durchklang“

Prüft vor dem Bau der App, ob zwei live gemischte Titel als ein Strom sauber auf den Sonos-Lautsprechern ankommen, und misst die Verzögerung.

    python3 sonos_test.py [Musikordner] [--box IP]

Ohne Angabe wird `/Volumes/Medien/03_MUSIC` gelesen. Es ertönt nichts, bevor im Browser „Strom an Sonos starten“ gedrückt wird. Start mit Lautstärke 12, höchstens 40. Beim Beenden bekommen die Räume Lautstärke, Gruppe und Warteschlange zurück. Übernimmt etwas anderes die Lautsprecher (z. B. die Alarmanlage), endet der Test, ohne sie noch anzufassen.
