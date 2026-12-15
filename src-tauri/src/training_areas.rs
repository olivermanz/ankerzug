use crate::storage::{Result, stored};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::LazyLock};

pub type Colors = BTreeMap<String, String>;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TrainingArea {
    pub id: String,
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnitType {
    pub id: String,
    pub code: String,
    pub name: String,
    pub training_area_id: Option<String>,
}

static AREAS: LazyLock<Vec<TrainingArea>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/app/training-areas.json"))
        .expect("valid bundled training areas")
});
pub static UNIT_TYPES: LazyLock<Vec<UnitType>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/app/unit-types.json"))
        .expect("valid bundled unit types")
});

pub fn default_colors() -> Colors {
    AREAS
        .iter()
        .map(|area| (area.id.clone(), area.color.clone()))
        .collect()
}

pub fn exists(id: &str) -> bool {
    AREAS.iter().any(|area| area.id == id)
}

pub fn valid_colors(colors: &Colors) -> bool {
    colors.len() == AREAS.len()
        && AREAS.iter().all(|area| {
            colors
                .get(&area.id)
                .is_some_and(|color| crate::session_types::valid_color(color))
        })
}

pub fn migrate(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "DROP TABLE content_category_refs;
         ALTER TABLE session_types RENAME TO legacy_session_types;
         CREATE TABLE training_areas (
            id TEXT NOT NULL PRIMARY KEY,
            name TEXT NOT NULL CHECK(length(trim(name)) > 0),
            color TEXT NOT NULL CHECK(length(color) = 7 AND substr(color, 1, 1) = '#'
                AND substr(color, 2) NOT GLOB '*[^0-9A-Fa-f]*')
         ) STRICT;
         CREATE TABLE session_types (
            id TEXT NOT NULL PRIMARY KEY,
            code TEXT NOT NULL UNIQUE CHECK(length(trim(code)) > 0),
            name TEXT NOT NULL CHECK(length(trim(name)) > 0),
            training_area_id TEXT REFERENCES training_areas(id)
         ) STRICT;",
    )?;
    seed_if_empty(connection)?;
    crate::content_categories::create_table(connection)
}

pub fn seed_if_empty(connection: &Connection) -> Result<()> {
    let empty: bool = connection.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM training_areas)",
        [],
        |row| row.get(0),
    )?;
    if empty {
        for area in AREAS.iter() {
            connection.execute(
                "INSERT INTO training_areas VALUES (?1, ?2, ?3)",
                params![area.id, area.name, area.color],
            )?;
        }
    }
    let empty: bool = connection.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM session_types)",
        [],
        |row| row.get(0),
    )?;
    if empty {
        for kind in UNIT_TYPES.iter() {
            connection.execute(
                "INSERT INTO session_types VALUES (?1, ?2, ?3, ?4)",
                params![kind.id, kind.code, kind.name, kind.training_area_id],
            )?;
        }
    }
    Ok(())
}

pub fn load_areas(connection: &Connection) -> Result<Vec<TrainingArea>> {
    let mut statement = connection.prepare("SELECT id, name, color FROM training_areas")?;
    let mut rows = statement
        .query_map([], |row| {
            Ok(TrainingArea {
                id: row.get(0)?,
                name: row.get(1)?,
                color: row.get(2)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let invalid = || stored("Ungültiger gespeicherter Katalog für Trainingsbereiche.");
    if rows.len() != AREAS.len() {
        return Err(invalid());
    }
    AREAS
        .iter()
        .map(|seed| {
            let index = rows
                .iter()
                .position(|row| row.id == seed.id)
                .ok_or_else(invalid)?;
            let area = rows.swap_remove(index);
            if area.name.trim().is_empty() || !crate::session_types::valid_color(&area.color) {
                return Err(invalid());
            }
            Ok(area)
        })
        .collect()
}

pub fn load_types(connection: &Connection) -> Result<Vec<UnitType>> {
    let mut statement =
        connection.prepare("SELECT id, code, name, training_area_id FROM session_types")?;
    let mut rows = statement
        .query_map([], |row| {
            Ok(UnitType {
                id: row.get(0)?,
                code: row.get(1)?,
                name: row.get(2)?,
                training_area_id: row.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let invalid = || stored("Ungültiger gespeicherter Katalog für Einheitentypen.");
    if rows.len() != UNIT_TYPES.len() {
        return Err(invalid());
    }
    UNIT_TYPES
        .iter()
        .map(|seed| {
            let index = rows
                .iter()
                .position(|row| row.id == seed.id && row.code == seed.code)
                .ok_or_else(invalid)?;
            let kind = rows.swap_remove(index);
            if kind.name.trim().is_empty() || kind.training_area_id != seed.training_area_id {
                return Err(invalid());
            }
            Ok(kind)
        })
        .collect()
}

pub fn save_colors(connection: &Connection, colors: &Colors) -> Result<()> {
    let mut statement =
        connection.prepare("UPDATE training_areas SET color = ?1 WHERE id = ?2 AND color <> ?1")?;
    for (id, color) in colors {
        statement.execute(params![color, id])?;
    }
    Ok(())
}
