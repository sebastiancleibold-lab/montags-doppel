FOGRA39L_coated.icc – aus colord (data/profiles), Lizenz CC0-1.0, © 2012 Richard Hughes.
Entspricht der Druckbedingung FOGRA39 (ISO 12647-2, gestrichenes Papier, wie "ISO Coated v2").

srgb-to-fogra39.bin – 33×33×33-Tabelle sRGB -> CMYK (je 4 Byte C,M,Y,K, 0 = keine Farbe),
perzeptiv mit Tiefenkompensierung, berechnet mit LittleCMS (lcms-wasm, MIT) aus dem Profil oben.
fogra39-proof.bin – 33×33×33-Tabelle sRGB -> CMYK -> sRGB (je 3 Byte) für die Bildschirm-Vorschau.
Index: ((r*33+g)*33+b) mit r,g,b = 0..32 (Wert*32/255).
