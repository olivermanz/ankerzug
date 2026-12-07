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
