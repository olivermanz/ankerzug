# Fehlerhilfe für Ankerzug

Bei einer Meldung in der App sind der genaue Wortlaut und die zuletzt ausgeführte Aktion hilfreich. Falls der MCP verbunden ist und die Diagnosefreigabe gespeichert wurde, kann `list_recent_diagnostics` ausgewählte Fehler aus dem laufenden Hauptfenster abrufen. Der Zeitstempel ist in UTC. Ein leerer Verlauf kann bedeuten, dass der Fehler außerhalb der erfassten Vorgänge auftrat oder das Hauptfenster seitdem neu geladen wurde.

## Codes für lokale Daten und Austauschdateien

| Code                 | Bedeutung und nächster Schritt                                                                                                                                                                                                                                                         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conflict`           | Der gespeicherte Stand hat sich geändert. Eigene noch nicht gespeicherte Eingaben sichern, den aktuellen Stand laden und die Änderung erneut prüfen.                                                                                                                                   |
| `invalidInput`       | Eingaben oder Daten eines Pakets wurden abgelehnt. Die konkrete Meldung in der App prüfen. Bei einem Paket das passende Ankerzug-Austauschformat verwenden.                                                                                                                            |
| `invalidStoredValue` | Ein gespeicherter Wert lässt sich nicht verarbeiten. Den aktuellen Datenbestand sichern und die Meldung mit App-Version für die Fehlersuche festhalten.                                                                                                                                |
| `storage`            | Ein Zugriff auf lokale Daten oder eine Datei ist fehlgeschlagen. Die Meldung in der App nennt gegebenenfalls die genauere Ursache. Je nach Vorgang prüfen, ob der Datenträger verfügbar ist und die App auf die Datei zugreifen kann.                                                  |
| `operationFailed`    | Der Vorgang ist fehlgeschlagen und hat keinen der obigen Codes geliefert. Die Meldung in der App heranziehen. Bei einer fehlgeschlagenen Importvorschau prüfen, ob das Paket im vorbereiteten MCP-Importordner liegt, zum ausgewählten Import passt und sich in Ankerzug öffnen lässt. |

Die Diagnose nennt den Vorgang, etwa Laden oder Speichern des Plans, Sicherung oder Wiederherstellung, Lesen eines Austauschpakets oder Prüfen und Übernehmen eines MCP-Imports. Der Vorgang allein belegt keine konkrete Fehlerursache.

## MCP-Verbindung

- **MCP_PORT_BIND_FAILED:** Unter **Einstellungen → MCP** erscheint die Meldung, wenn Ankerzug den lokalen Port 39227 nicht öffnen kann. Falls bereits ein anderer Ankerzug-Prozess oder Dienst den Port benutzt, diesen beenden und die MCP-Einstellungen erneut speichern.
- **Invalid bearer token / HTTP 401:** Unter **Einstellungen → MCP** den aktuellen Token für den angezeigten Endpunkt prüfen. Den Token ausschließlich in der Konfiguration des MCP-Clients hinterlegen. Nach einer Rotation dort den neuen Token eintragen.
- **Request body too large / HTTP 413:** Die Größenbegrenzung beträgt 16 KiB je Anfrage. Terminentscheidungen mit `preview_training_schedule` in kleinen Gruppen und jeweils mit der aktuellen `previewId` senden. Zur Übernahme genügen die Vorschau-ID, die erwartete Revision und `confirmed: true`.
- **MCP webview is not ready / HTTP 503:** Die Desktop-App und ihr Hauptfenster öffnen. Den Verbindungsstatus unter **Einstellungen → MCP** prüfen.
- **MCP webview timed out / HTTP 504:** Sobald das Hauptfenster wieder reagiert, eine lesende Abfrage erneut versuchen. Bei einem Import zuerst in der App nach einem offenen Prüfauftrag sehen. Für Planungsvorschauen und Einheiten gilt der Ablauf unten.
- **MCP access mode is read-only / MCP-Zugriff ist schreibgeschützt:** Vorschauen sind lesend verfügbar. Für die Übernahme, das Speichern von Einheiten und den Import **Lesen und Schreiben** mit Token-Authentifizierung auswählen und speichern. Die Importprüfung anschließend in Ankerzug öffnen.
- **Freigabe der Planungstexte erforderlich:** Für PDF-Exporte und die Auswahl benutzerdefinierter Phasen **Schützennamen und Planungstexte für MCP freigeben** prüfen und bei Zustimmung speichern. Anschließend die Planungsvorschau mit dem aktuellen Zugriff neu erstellen.

## Planungsvorschau und Speichern

- **Vorschau nicht mehr verfügbar / Die Planung wurde geändert:** Lade den gespeicherten Stand neu, berechne eine aktuelle Vorschau und lass sie erneut bestätigen. Das gilt auch nach einem Neustart, nach Änderungen der MCP-Einstellungen oder bei der ID einer überarbeiteten Vorschau.
- **Eine Entscheidung ist offen:** Prüfe Phasenersetzung, Konflikte und die zulässigen Entscheidungen der Terminzeilen. Übernimm die letzte Vorschau nach ausdrücklicher Zustimmung und mit ihrer eigenen Revision.
- **Die Antwort auf eine Übernahme ging verloren:** Im laufenden Ankerzug kann `apply_planning_preview` mit exakt denselben bestätigten Argumenten erneut aufgerufen werden. Ein noch gespeichertes Ergebnis wird wieder ausgegeben. Wenn es fehlt oder Ankerzug neu gestartet wurde, prüfe zuerst Makrozyklus, Mesozyklen, Slots und Einheiten mit den Lesewerkzeugen. Entscheide erst danach über eine neue Vorschau.
- **Die Antwort auf das Speichern einer Einheit ging verloren:** Prüfe mit `find_training_session_appointments` oder `list_training_sessions`, ob die Einheit am genauen Termin gespeichert wurde. Verwende für einen erneuten Schreibversuch die aktuelle Terminprüfung und hole die erforderliche Zustimmung ein.
