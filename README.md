# Trefferaufnahme

Web-App zur Trefferaufnahme mit der Luftpistole. Vergleicht Bilder der Scheibe vor und nach dem Schuss, erkennt neue Löcher und wertet Ringe und Zehntel.

- **Foto-Modus:** leere Scheibe fotografieren, dann nach jedem Schuss oder jeder Serie ein Foto.
- **Live-Modus:** iPhone auf dem Stativ, die App hört auf den Schuss und sucht danach das neue Loch. Kamera und Mikrofon funktionieren nur, wenn die Seite direkt im Browser läuft (diese GitHub-Pages-Seite), nicht innerhalb von Claude.
- Trainingsverlauf bleibt im Browser des Geräts. Export als CSV (Trennzeichen Semikolon, Dezimalpunkt) für Qlik.

Dateien: `index.html` (Oberfläche), `app.js` (Bedienung), `core.js` (Bildverarbeitung ohne externe Bibliotheken).
