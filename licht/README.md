# Licht – Fernbedienung für Home Assistant

Eine einzelne Webseite, die Steckdosen über die WebSocket-Schnittstelle von Home Assistant schaltet.

- **Ort:** `/config/www/licht/` in Home Assistant, erreichbar unter `http://<Home Assistant>:8123/local/licht/index.html`.
  Von GitHub Pages (https) aus kann der Browser ein lokales Home Assistant (http) nicht ansprechen, dort läuft nur eine Vorschau.
- **Anmeldung:** über die normale Anmeldeseite von Home Assistant. In den Dateien steht kein Token.
- **Lampen ändern:** Liste `LAMPS` am Anfang des Skripts in `index.html`.
