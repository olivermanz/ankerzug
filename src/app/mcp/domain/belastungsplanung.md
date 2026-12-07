# Belastungsplanung in Ankerzug

## Planungsprofil

Ankerzug unterscheidet drei unabhängige Dimensionen:

- **Umfang (Volumen)** beschreibt, wie viel Training vorgesehen ist.
- **Intensität** beschreibt, wie beanspruchend das Training geplant ist.
- **Wettkampfspezifik** beschreibt, wie nah das Training an den Anforderungen des Wettkampfs liegt.

Die Dimensionen verwenden jeweils eine Skala von 1 bis 5. Ein hoher Umfang lässt deshalb keinen Schluss auf die Intensität oder die Wettkampfspezifik zu. Eine fehlende Einstufung bedeutet, dass der Wert offen ist.

Ein Mesozyklus kann Umfang und Wettkampfspezifik vorgeben. Die Intensität eines neuen Profilvorschlags stammt aus der konfigurierten Phasenvorgabe. Beim Übernehmen eines Profilvorschlags ergänzt Ankerzug offene Dimensionen und erhält vorhandene Werte. Die Werte beschreiben den Trainingsplan.

## Geplante Pfeilzahlen

Die geplante Pfeilzahl ist eine absolute Anzahl. Sie wird unabhängig vom Planungsprofil geführt. Wenn für eine Einheit eine Pfeilzahl vorliegt, hat sie in der Mesozyklusübersicht Vorrang. Andernfalls ergibt sich eine vollständige Pfeilzahl aus den Blöcken, sobald mindestens ein Block vorhanden ist und alle Blöcke einen Wert haben. Null ist eine ausdrückliche Angabe.

**Beispiel.** Sind in zwei Blöcken 30 Pfeile und 20 Pfeile eingetragen und bleibt die Menge eines dritten Blocks offen, stehen 50 Pfeile als Teilsumme zur Verfügung. Die Gesamtzahl der Einheit bleibt offen. Liegt für die Einheit selbst eine geplante Pfeilzahl von 60 vor, zählt die Übersicht 60.

Die Mesozyklusübersicht bezieht sich auf den gemeinsamen Plan. Sie zählt geplante Pfeile einmal je Einheit und berücksichtigt bei einer Verschiebung den Ersatztermin anstelle des verschobenen Ursprungstermins. Abgesagte Einheiten bleiben als Teil des Plans sichtbar. Individuelle Aufgaben können eigene geplante Pfeilzahlen enthalten.
