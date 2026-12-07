use crate::{
    models::Workspace,
    session_types::SessionTypeDefinition,
    storage::{Result, content_blocks_with_owner, stored},
};
use rusqlite::{Connection, params};
use std::collections::HashMap;

type BlockKey = (String, String, String);
type CategoryRefs = HashMap<BlockKey, Option<String>>;

pub fn create_table(connection: &Connection) -> Result<()> {
    connection.execute_batch(
        "CREATE TABLE content_category_refs (
            owner_kind TEXT NOT NULL CHECK(owner_kind IN ('template', 'session', 'baseline')),
            owner_id TEXT NOT NULL,
            block_id TEXT NOT NULL,
            document_id INTEGER NOT NULL DEFAULT 1 CHECK(document_id = 1)
                REFERENCES documents(id) ON DELETE CASCADE,
            fk_category TEXT REFERENCES session_types(id),
            PRIMARY KEY (owner_kind, owner_id, block_id)
        ) STRICT;
        CREATE INDEX content_category_refs_by_category ON content_category_refs(fk_category);",
    )?;
    Ok(())
}

pub fn canonical_code(code: &str) -> &str {
    match code {
        "Regeneration" => "Pause",
        "Koordination" => "KT",
        "Mentaltraining" => "MT",
        "Material / Tuning" => "M-T",
        "Technik" => "ET",
        "Volumentraining" => "KNT",
        "Kraft / spezifische Kraft" => "KAT",
        "Scoring" => "LK",
        "Wettkampfsimulation" | "Matchplay / Duelle" => "BAT-WE",
        "Blank Bale / Scheibe ohne Wertung" => "BAT",
        _ => code,
    }
}

fn expected_refs(workspace: &Workspace, catalog: &[SessionTypeDefinition]) -> CategoryRefs {
    let ids_by_code: HashMap<_, _> = catalog
        .iter()
        .map(|entry| (entry.code.as_str(), entry.id.as_str()))
        .collect();
    content_blocks_with_owner(workspace)
        .map(|(kind, owner, block)| {
            (
                (kind.into(), owner.into(), block.id.clone()),
                ids_by_code
                    .get(canonical_code(&block.category))
                    .map(|id| (*id).into()),
            )
        })
        .collect()
}

fn load(connection: &Connection) -> Result<CategoryRefs> {
    let mut statement = connection
        .prepare("SELECT owner_kind, owner_id, block_id, fk_category FROM content_category_refs")?;
    Ok(statement
        .query_map([], |row| {
            Ok(((row.get(0)?, row.get(1)?, row.get(2)?), row.get(3)?))
        })?
        .collect::<rusqlite::Result<_>>()?)
}

pub fn verify(
    connection: &Connection,
    workspace: &Workspace,
    catalog: &[SessionTypeDefinition],
) -> Result<()> {
    if load(connection)? != expected_refs(workspace, catalog) {
        return Err(stored(
            "Ungültige gespeicherte Kategoriezuordnung für Trainingsinhalte.",
        ));
    }
    Ok(())
}

pub fn replace_changed(
    connection: &Connection,
    workspace: &Workspace,
    catalog: &[SessionTypeDefinition],
) -> Result<()> {
    let mut previous = load(connection)?;
    let mut upsert = connection.prepare(
        "INSERT INTO content_category_refs (owner_kind, owner_id, block_id, fk_category)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(owner_kind, owner_id, block_id) DO UPDATE SET fk_category=excluded.fk_category",
    )?;
    for (key, category) in expected_refs(workspace, catalog) {
        if previous.remove(&key).as_ref() != Some(&category) {
            upsert.execute(params![key.0, key.1, key.2, category])?;
        }
    }
    let mut delete = connection.prepare(
        "DELETE FROM content_category_refs WHERE owner_kind=?1 AND owner_id=?2 AND block_id=?3",
    )?;
    for (kind, owner, block) in previous.into_keys() {
        delete.execute(params![kind, owner, block])?;
    }
    Ok(())
}
