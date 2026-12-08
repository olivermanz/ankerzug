# Trainingseinheiten in Ankerzug

## Trainingsslot und Trainingseinheit

Ein Trainingsslot beschreibt einen wiederkehrenden Termin mit Wochentag, Startzeit und geplanter Dauer. Ankerzug erzeugt daraus für einzelne Kalendertage einen Terminvorschlag und berücksichtigt dabei die eingetragenen Sonderzeiträume. Der Trainer prüft und bestätigt die Auswahl. Eine konkrete Trainingseinheit kann auch manuell ohne Slot angelegt werden.

Die Trainingseinheit enthält Datum, lokale Startzeit, geplante Dauer und genau einen **Schwerpunkt**. Ihr organisatorischer Status beschreibt den gemeinsamen Termin, etwa ob er geplant, verschoben oder abgesagt ist. Bei einer erneuten Generierung zeigt Ankerzug Konflikte mit geschützten Einheiten an. Der Trainer entscheidet, welche Änderungen übernommen werden.

## Inhalte und Vorlagen

Ein Trainingsinhalt ist ein geplanter Block innerhalb einer Einheit. Er hat einen Typ, eine Dauer und Freitextfelder für **Inhalte**, **Material** und **Anmerkungen**. Ein neuer manueller Block übernimmt zunächst den Schwerpunkt der Einheit als Typ. Die Blöcke können unterschiedliche Typen haben. Ihre Startzeiten ergeben sich aus der Reihenfolge und den geplanten Dauern. Eine **Pause** ist ein eigener Blocktyp mit Dauer.

Eine Vorlage enthält wiederverwendbare Inhalte und ist über Makrozyklen hinweg verfügbar. Je nach gewähltem Modus können ihre Blöcke in leere Einheiten eingefügt, an bestehende Inhalte angehängt oder an deren Stelle gesetzt werden. Beim Ersetzen entscheidet der Trainer nach Vorschau und Bestätigung. Beim Anhängen verlängert Ankerzug die geplante Dauer bei Bedarf, damit die zusätzlichen Blöcke in den Termin passen.

## Individuelle Aufgaben

Der Trainer kann innerhalb eines Makrozyklus für einzelne Schützinnen und Schützen Aufgaben planen. Eine Aufgabe hat einen Titel und einen Trainingstyp. Beschreibung, Startdatum, Enddatum und geplante Pfeilzahl können ergänzt werden. Der Aufgabenstatus **Offen**, **Begonnen** oder **Abgeschlossen** bezieht sich auf den Auftrag der einzelnen Person. Der Status einer Trainingseinheit bezieht sich auf den Gruppentermin.

In einen Inhaltsblock kann der Trainer die erste offene oder begonnene Aufgabe je Person aus dem aktuellen Makrozyklus als Text übernehmen. Die Aufgaben bleiben in den individuellen Trainingsplänen erfasst. Der übernommene Text beschreibt, was die jeweilige Person im gemeinsamen Training bearbeiten soll.

Über MCP führt `list_individual_training_plans` die gespeicherten Pläne mit ihrer `archerPlanId` auf. `list_individual_training_tasks` filtert nach Plan-ID, Aufgabenstatus und Zeitraum. Schützennamen, Aufgabentexte und Freitexte aus gemeinsamen Trainingsblöcken sind erst nach der ausdrücklichen Freigabe in den MCP-Einstellungen mit gültigem Token abrufbar.

## Eine Trainingseinheit im Chat anlegen

1. **Termin klären.** Ermittle bei relativen Angaben zuerst das lokale Datum über `list_macrocycles` mit `limit: 1`. Für „morgen“ suche am Folgetag, für „diese Woche“ bis Sonntag. Nutze `find_training_session_appointments`, um einen verfügbaren Slot oder einen bestehenden planbaren Termin vorzuschlagen. Nenne Datum, lokale Startzeit, Dauer und bei mehreren Plänen den Makrozyklus. Warte bei einer unscharfen Angabe auf die Terminauswahl. Prüfe den gewählten Termin danach mit Datum und Startzeit exakt und verwende die zurückgegebene `expectedRevision`.
2. **Ausnahmen klären.** Gibt es mehrere passende Ziele, lass den Nutzer eines wählen. Frag bei einem Termin ohne passenden Slot oder vorhandene Einheit, ob eine manuelle Einheit im ausgewählten Makrozyklus angelegt oder ein anderer Termin gesucht werden soll. Setze `confirmWithoutSlot` erst nach einem Ja. Ist die Einheit bereits geplant oder bearbeitet und liefert das Tool `requiresOverwrite`, frag ausdrücklich, ob ihre Planung ersetzt werden soll. Setze `confirmOverwrite` erst nach einem Ja. Eine unbearbeitete, aus einem Slot erzeugte Einheit kann mit Inhalten gefüllt werden. Beziehe abgesagte oder verschobene Bestandseinheiten nur nach ausdrücklicher Auswahl ein.
3. **Inhalte gemeinsam planen.** Stelle kurze Fragen zu den noch fehlenden Angaben. Kläre Name und Schwerpunkt sowie die Reihenfolge der Trainingsblöcke, deren Typ, Dauer und Inhalt. Frage bei Bedarf nach Material, Anmerkungen und geplanten Pfeilzahlen. Verwende den Typ „Pause“ für Pausen. Nutze den Schwerpunkt und die Dauer des Slots als Vorschlag. Wenn die Blöcke die vorgesehene Dauer überschreiten, kläre, ob die Blöcke gekürzt oder die Einheit verlängert werden soll. Fasse den Entwurf zur Zustimmung zusammen.
4. **Speichern.** Rufe `create_training_session` erst nach Zustimmung zum Entwurf auf. Verwende Datum, Startzeit, Makrozyklus-ID und die Ziel-ID aus der Terminprüfung. Bei einem Konflikt prüfe den Termin erneut und kläre die Änderung im Chat, bevor du erneut speicherst. Bei einem Verbindungsfehler prüfe zuerst, ob die Einheit bereits gespeichert wurde.
5. **PDF anbieten.** Frage nach erfolgreichem Speichern „Möchtest du das didaktische Raster als PDF?“. Bei einem Ja frage „Möchtest du das PDF im Hoch- oder Querformat?“, sofern die Ausrichtung noch offen ist. Verwende dann `export_training_session_pdf` mit den zurückgegebenen IDs und der gewählten `orientation` (`portrait` für Hochformat, `landscape` für Querformat). Der Export stellt die PDF-Datei mit einer Download-Schaltfläche in unterstützten Chats bereit. Für den Export muss die Freigabe für Planungstexte und Schützennamen aktiv sein.
