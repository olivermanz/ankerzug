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
- **Invalid bearer token / HTTP 401:** Unter **Einstellungen → MCP** prüfen, ob der Client den aktuellen Token für den angezeigten Endpunkt verwendet. Den Token im Client hinterlegen und aus Chatnachrichten heraushalten.
- **MCP webview is not ready / HTTP 503:** Die Desktop-App und ihr Hauptfenster öffnen. Den Verbindungsstatus unter **Einstellungen → MCP** prüfen.
- **MCP webview timed out / HTTP 504:** Ankerzug hat innerhalb des Zeitlimits nicht geantwortet. Sobald das Hauptfenster wieder reagiert, eine lesende Abfrage erneut versuchen. Bei einem Import zuerst in der App prüfen, ob bereits ein Auftrag zur lokalen Prüfung vorliegt.
- **MCP access mode is read-only:** Für einen Import **Lesen und Schreiben** mit Token-Authentifizierung auswählen und speichern. Die Importprüfung anschließend in Ankerzug öffnen.
