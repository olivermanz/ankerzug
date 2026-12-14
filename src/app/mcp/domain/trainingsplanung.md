# Trainingsplanung in Ankerzug

## Makrozyklus und Wettkämpfe

Ein Makrozyklus umfasst den gemeinsamen Trainingsplan für einen festgelegten Zeitraum. Er enthält Wettkämpfe, Mesozyklen, Sonderzeiträume, Trainingsslots und Trainingseinheiten. Individuelle Trainingspläne gehören ebenfalls zu diesem Makrozyklus. Bei Zeiträumen zählen Start- und Enddatum mit.

Wettkämpfe haben die Priorität A, B oder C. A-Wettkämpfe bilden die Höhepunkte für den Mesozyklusvorschlag. Ein A-Wettkampf kann als Hauptwettkampf hinterlegt sein. Das Ende des Makrozyklus ist ein eigenes Datum. B- und C-Wettkämpfe lösen im Vorschlag keinen neuen Vorbereitungsabschnitt aus.

## Mesozyklen

Der mitgelieferte Phasenkatalog enthält diese Typen:

| Kürzel | Phase                              |
| ------ | ---------------------------------- |
| VP1    | Vorbereitungsphase 1               |
| VP2    | Vorbereitungsphase 2               |
| WP     | Wettkampfphase                     |
| UWV    | Unmittelbare Wettkampfvorbereitung |
| UEP    | Übergangsphase                     |

Der Vorschlag verwendet die konfigurierten Phasen, ihre Reihenfolge und Gewichte sowie die Schwellen für kurze Zyklen und nahe A-Höhepunkte. Auch die maximale Dauer der UWV ist konfigurierbar. Bei kurzen Abschnitten können Phasen entfallen. Liegt das Zyklusende nach dem letzten A-Wettkampf, kann der verbleibende Zeitraum als UEP vorgeschlagen werden.

**Beispiel mit dem mitgelieferten Phasenkatalog.** Fallen zwei A-Wettkämpfe in den konfigurierten Abstand für nahe Höhepunkte, setzt der Vorschlag zwischen ihnen mit WP und UWV fort. Bei A-Wettkämpfen am selben Tag wird ein gemeinsamer Höhepunkt geplant. Für einen konkreten Plan sind die tatsächlichen Wettkampfdaten und die aktuelle Phasenkonfiguration maßgeblich.

Die mitgelieferten Einstellungen sind editierbare Startwerte für den Vorschlag. Der Trainer kann Phasen und Zielwettkämpfe manuell festlegen. Beim Ersetzen bestehender Mesozyklen zeigt Ankerzug die vorgesehenen Zuordnungen vor der Bestätigung an.

## Sonderzeiträume und Erholung

Ferien, Urlaub, Trainingslager und Erholungszeiträume werden über die eingetragenen Sonderzeiträume und deren Trainingsregel berücksichtigt. Schulferien beginnen mit der Regel **Training normal**. Für eine Erholungszeit kann der Trainer beispielsweise **Training reduzieren** oder **Training aussetzen** wählen.

- Bei **Training reduzieren** können bestimmte Slots beibehalten oder die geplante Dauer prozentual reduziert werden. Ohne zusätzliche Vorgaben bleibt der Termin als reduziert gekennzeichnet.
- Bei **Training aussetzen** sind die betroffenen Termine im Vorschlag zunächst abgewählt. Der Trainer kann die Auswahl ändern.
- Slots, die nur für Trainingslager vorgesehen sind, werden in ausdrücklich als Trainingslager konfigurierten Zeiträumen vorgeschlagen.

## Einen Makrozyklus im Chat planen

Für einen bestehenden Plan zunächst `list_macrocycles` aufrufen und den gewünschten Makrozyklus auswählen. Bei überlappenden Zyklen die Auswahl klären. `list_competitions`, `list_special_periods` und `list_training_slots` liefern die gespeicherten Eingaben und ihre IDs für den gewählten `macrocycleId`. Datumswerte verwenden `YYYY-MM-DD` mit inklusiven Grenzen, Startzeiten die lokale Uhrzeit im Format `HH:mm` und Dauern ganze Minuten.

### 1. Planungseingaben vorschlagen

`preview_macrocycle` legt mit `newCycle` einen Entwurf auf Grundlage der gespeicherten Planungsvorlage an. Gib Name, Startdatum, Enddatum, die Wettkämpfe und den Hauptwettkampf an. Slots und Sonderzeiträume können im selben Aufruf hinzukommen. Verwende für neue Datensätze kurze eindeutige `ref`-Werte. Ein Verweis auf einen neuen Datensatz hat die Form `{"ref":"dienstag"}`, ein Verweis auf einen gespeicherten Datensatz die Form `{"id":"…"}`.

```json
{
  "newCycle": {
    "name": "Hallenplanung",
    "startDate": "2027-01-04",
    "endDate": "2027-03-03",
    "competitions": [
      { "ref": "finale", "name": "Hallenmeisterschaft", "date": "2027-02-28", "priority": "A" }
    ],
    "mainCompetition": { "ref": "finale" },
    "slots": [
      {
        "ref": "dienstag",
        "name": "Dienstagstraining",
        "weekday": 2,
        "startTime": "18:00",
        "defaultDuration": 90
      }
    ],
    "specialPeriods": [
      {
        "ref": "ferien",
        "name": "Schulferien",
        "startDate": "2027-02-08",
        "endDate": "2027-02-14",
        "type": "school",
        "trainingPolicy": "reduced",
        "durationPercent": 70,
        "retainedSlots": [{ "ref": "dienstag" }]
      }
    ]
  }
}
```

Der Hauptwettkampf muss ein A-Wettkampf im Zeitraum sein. Bei Slots steht Sonntag für `0` und Samstag für `6`. Mit `campOnly: true` wird der Slot nur während eines Trainingslagers vorgeschlagen. `validFrom` und `validUntil` begrenzen die Gültigkeit. Für Sonderzeiträume lassen sich `normal`, `reduced`, `suspended`, `camp` und `unchanged` als `trainingPolicy` angeben. Bei einer Reduktion bestimmen `durationPercent` und `retainedSlots` unabhängig voneinander die Dauer und die Auswahl. `retainedSlots: null` lässt alle Slots zu, eine leere Liste wählt alle ab. Bei überlappenden Sonderzeiträumen gilt für die Dauer der niedrigste Prozentsatz. Aussetzen und die Auswahl beibehaltener Slots wirken auf die Terminauswahl.

Für einen bestehenden Zyklus verwende `macrocycleId` und `changes`. Innerhalb von `competitions`, `slots` und `specialPeriods` enthält `add` neue Einträge mit `ref` und `update` gezielte Änderungen mit vorhandener `id`. `changes` kann außerdem Name, Datumsgrenzen und Hauptwettkampf ändern. Ausgelassene Werte werden aus dem gespeicherten Plan übernommen. Für das Löschen von Zyklen oder Planungseingaben nutze den Desktop-Editor.

Prüfe die Zusammenfassung, `errors`, Warnungen zu überlappenden Makrozyklen und die Auswirkungen auf vorhandene Termine unter `impact`. Korrigiere Eingaben mit einem neuen Aufruf und verwende danach die neue ID. Frage nach Zustimmung zur gültigen Vorschau und übernimm sie wie unten beschrieben. Eine geänderte Slot- oder Periodenregel wird anschließend in der eigenen Terminvorschau auf die vorhandenen Termine angewendet.

### 2. Mesozyklen vorschlagen

Rufe für den gespeicherten Zyklus `preview_mesocycles` mit `macrocycleId` auf. Zeige Phasengrenzen, Zielwettkämpfe, Belastungsprofile, erhaltene und zu ersetzende Phasen sowie geänderte Zuordnungen. Um weitere Zuordnungen zu lesen, rufe dasselbe Tool mit der aktuellen `previewId` und `offset` aus `assignments.nextOffset` auf. Die letzte Seite liefert `null`.

Mit `previewId` und `edits` lassen sich vorgeschlagene Phasen über `phaseId` ändern. Bearbeitbar sind `startDate`, `endDate`, `type`, `targetCompetitionId`, `volume`, `intensity` und `competitionSpecificity`. `null` öffnet einen Zielverweis oder eine Profildimension. Bereits gespeicherte Mesozyklen erfordern bei `requiresReplacementDecision` eine bewusste Entscheidung. Frage ausdrücklich nach dem Ersetzen und sende nach Zustimmung `replacement: "replace"` zusammen mit der `previewId`. Prüfe danach die neu berechneten Zuordnungen, Warnungen und die neue Vorschau. Die endgültige Bestätigung bezieht sich auf deren ID.

### 3. Trainingstermine vorschlagen

Rufe `preview_training_schedule` mit `macrocycleId` für den ganzen gespeicherten Zyklus auf. Ankerzug wählt die erste Erzeugung oder die Regenerierung anhand vorhandener Einheiten und Ausschlüsse. Mit `mode: "regeneration"` lässt sich auch für einen inzwischen leeren Plan die Regenerierung prüfen.

Die Antwort zeigt zählbare Auswirkungen auf die gesamte Planung sowie paginierte `items`. Lies weitere Seiten mit `previewId` und `offset` aus `nextOffset`. Jede Zeile hat eine stabile `rowId` und erklärt ihre Auswahl mit Gründen, bisherigen und vorgeschlagenen Termindaten. Prüfe bei Konflikten auch die Daten, die bei der Entscheidung tatsächlich gelten. Bestehende Ausschlüsse sind als `savedExclusion` gekennzeichnet. Das Feld `willPersistExclusion` zeigt, ob die aktuelle Entscheidung einen zusätzlichen Ausschluss speichert. Bei der ersten Erzeugung speichert Ankerzug abgewählte Termine als Ausschlüsse. Bei der Regenerierung gilt das Unterdrücken eines Termins durch eine Planungsregel für diese Berechnung. Ein Ausschluss entsteht beim bewussten Abwählen eines neuen, vorgeschlagenen Termins.

Sende gezielte `overrides` mit `rowId` und einer Entscheidung aus `allowedChoices`. `apply` übernimmt den Vorschlag, `keep` behält gespeicherte Einheiten oder verzichtet auf eine neue Einheit, `remove` entfernt eine dafür freigegebene Einheit. Mit `mesocycleId` kann eine erlaubte Zuordnung gewählt werden. `null` lässt die Zuordnung offen. Bei der ersten Erzeugung kannst du auch `durationMinutes` bearbeiten. Verwende `acceptSuggestedProfile: true`, wenn der Trainer offene Belastungsdimensionen für ausgewählte neue oder automatisch geänderte Termine aus dem Vorschlag übernehmen möchte. Gespeicherte Profilwerte bleiben erhalten.

Sende umfangreiche Entscheidungen in mehreren kleinen Aufrufen. Jede Überarbeitung liefert eine neue `previewId`, die bisherigen Entscheidungen und die stabilen Zeilen-IDs bleiben im fortgesetzten Entwurf verfügbar. Entscheide alle Konflikte und prüfe vor der Zustimmung die abschließenden Änderungen, insbesondere Entfernungen und neue Ausschlüsse.

### Eine Vorschau übernehmen oder verwerfen

Jede Stufe wird einzeln übernommen. Stelle eine gültige endgültige Vorschau zur ausdrücklichen Bestätigung vor. `preview_macrocycle` liefert dafür eine `previewId`. Bei Phasen und Terminen muss außerdem `canApply` wahr sein. Rufe nach Zustimmung `apply_planning_preview` ausschließlich mit `previewId`, `expectedRevision` und `confirmed: true` aus diesem Ablauf auf. Verwende die zurückgegebenen IDs und die unter `lookup` genannten Lesewerkzeuge zur Prüfung des gespeicherten Stands.

Zum Verwerfen der Vorschau den Ablauf beenden. Ankerzug speichert den Entwurf erst bei der Übernahme. Vorschauen laufen ab, sind an den gespeicherten Stand sowie an den Zugriff gebunden und gehen beim Neustart oder beim Ändern der MCP-Einstellungen verloren. Erstelle bei einer alten, abgelaufenen oder ungültigen Vorschau eine neue und hole erneut Zustimmung ein.

Bei einer verlorenen Antwort kann dieselbe bereits bestätigte Übernahme im laufenden Ankerzug erneut angefragt werden. Solange das Ergebnis in Ankerzug vorliegt, liefert die Wiederholung dasselbe Ergebnis. Prüfe nach einem Neustart zuerst den gespeicherten Stand mit den Lesewerkzeugen. Für das Übernehmen ist **Lesen und Schreiben** mit gültigem Token erforderlich. Den Token ausschließlich im MCP-Client hinterlegen. Die Freigabe für Planungstexte wird separat in Ankerzug gespeichert.

Neu erzeugte Termine haben zunächst keine Trainingsblöcke. Führende Trainingsbereiche ergeben sich aus den geplanten Blockminuten. In Phasen mit der Wettkampfwarnung zählt ein `WKT`-Block in einem geplanten oder durchgeführten Termin.
