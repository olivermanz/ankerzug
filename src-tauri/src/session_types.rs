use crate::{
    models::SessionType,
    storage::{Result, stored},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::LazyLock};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    SessionAndContent,
    ContentOnly,
}

impl Scope {
    fn as_str(self) -> &'static str {
        match self {
            Self::SessionAndContent => "sessionAndContent",
            Self::ContentOnly => "contentOnly",
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SessionTypeDefinition {
    pub id: String,
    pub code: String,
    pub name: String,
    pub color: String,
    pub scope: Scope,
}

pub static SEED: LazyLock<Vec<SessionTypeDefinition>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../src/app/session-types.json"))
        .expect("valid bundled session type seed")
});

pub fn session_seed() -> impl Iterator<Item = &'static SessionTypeDefinition> {
    SEED.iter()
        .filter(|entry| entry.scope == Scope::SessionAndContent)
}

pub fn valid_color(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}

pub fn valid_colors(colors: &BTreeMap<SessionType, String>) -> bool {
    colors.len() == session_seed().count()
        && colors.iter().all(|(code, color)| {
            valid_color(color) && session_seed().any(|entry| entry.code == code.as_str())
        })
}

pub fn seed_if_empty(connection: &Connection) -> Result<()> {
    let empty: bool = connection.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM session_types)",
        [],
        |row| row.get(0),
    )?;
    if empty {
        insert_entries(connection, SEED.iter())?;
    }
    Ok(())
}

fn insert_entries<'a>(
    connection: &Connection,
    entries: impl Iterator<Item = &'a SessionTypeDefinition>,
) -> Result<()> {
    let mut statement = connection.prepare(
        "INSERT INTO session_types (id, code, name, color, scope) VALUES (?1, ?2, ?3, ?4, ?5)",
    )?;
    for entry in entries {
        statement.execute(params![
            entry.id,
            entry.code,
            entry.name,
            entry.color,
            entry.scope.as_str()
        ])?;
    }
    Ok(())
}

pub fn migrate_v11(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "ALTER TABLE session_types ADD COLUMN scope TEXT NOT NULL DEFAULT 'sessionAndContent'
         CHECK(scope IN ('sessionAndContent', 'contentOnly'));",
    )?;
    let was_empty: bool = connection.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM session_types)",
        [],
        |row| row.get(0),
    )?;
    if was_empty {
        seed_if_empty(connection)?;
    } else {
        insert_entries(
            connection,
            SEED.iter()
                .filter(|entry| entry.scope == Scope::ContentOnly),
        )?;
    }
    Ok(())
}

pub fn load(connection: &Connection, legacy: bool) -> Result<Vec<SessionTypeDefinition>> {
    let mut statement = connection.prepare(if legacy {
        "SELECT id, code, name, color, scope FROM legacy_session_types"
    } else {
        "SELECT id, code, name, color, scope FROM session_types"
    })?;
    let mut rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let invalid = || stored("Ungültiger gespeicherter Katalog für Trainingstypen.");
    if rows.len() != SEED.len() {
        return Err(invalid());
    }
    let mut ordered = Vec::with_capacity(rows.len());
    for seed in SEED.iter() {
        let index = rows
            .iter()
            .position(|(id, code, _, _, _)| id == &seed.id && code == &seed.code)
            .ok_or_else(invalid)?;
        let (id, code, name, color, scope) = rows.swap_remove(index);
        if name.trim().is_empty() || !valid_color(&color) || scope != seed.scope.as_str() {
            return Err(invalid());
        }
        ordered.push(SessionTypeDefinition {
            id,
            code,
            name,
            color,
            scope: seed.scope,
        });
    }
    Ok(ordered)
}

pub fn colors(entries: &[SessionTypeDefinition]) -> Result<BTreeMap<SessionType, String>> {
    entries
        .iter()
        .filter(|entry| entry.scope == Scope::SessionAndContent)
        .map(|entry| {
            SessionType::try_from(entry.code.clone())
                .map(|kind| (kind, entry.color.clone()))
                .map_err(stored)
        })
        .collect()
}

pub fn save_colors(
    connection: &Connection,
    colors: &BTreeMap<SessionType, String>,
    legacy: bool,
) -> Result<()> {
    let mut statement = connection.prepare(if legacy {
        "UPDATE legacy_session_types SET color = ?1 WHERE code = ?2 AND color <> ?1"
    } else {
        "UPDATE session_types SET color = ?1 WHERE code = ?2 AND color <> ?1"
    })?;
    for (kind, color) in colors {
        statement.execute(params![color, kind.as_str()])?;
    }
    Ok(())
}

pub fn migrate_v10(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "CREATE TABLE session_types (
            id TEXT NOT NULL PRIMARY KEY,
            code TEXT NOT NULL UNIQUE CHECK(length(trim(code)) > 0),
            name TEXT NOT NULL CHECK(length(trim(name)) > 0),
            color TEXT NOT NULL CHECK(length(color) = 7 AND substr(color, 1, 1) = '#'
                AND substr(color, 2) NOT GLOB '*[^0-9A-Fa-f]*')
        ) STRICT;",
    )?;
    let mut insert = connection
        .prepare("INSERT INTO session_types (id, code, name, color) VALUES (?1, ?2, ?3, ?4)")?;
    for entry in session_seed() {
        insert.execute(params![entry.id, entry.code, entry.name, entry.color])?;
    }
    let legacy_colors: Option<String> = connection
        .query_row(
            "SELECT payload -> '$.sessionTypeColors' FROM documents WHERE id = 1",
            [],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();
    if let Some(legacy_colors) = legacy_colors {
        let colors = serde_json::from_str(&legacy_colors)
            .map_err(|_| stored("Ungültige gespeicherte Farben für Trainingstypen."))?;
        if !valid_colors(&colors) {
            return Err(stored("Ungültige gespeicherte Farben für Trainingstypen."));
        }
        save_colors(connection, &colors, false)?;
        connection.execute(
            "UPDATE documents SET payload = json_remove(payload, '$.sessionTypeColors') WHERE id = 1",
            [],
        )?;
    }
    Ok(())
}
