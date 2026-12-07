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
