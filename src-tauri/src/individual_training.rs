use crate::models::{
    DEFAULT_INDIVIDUAL_TRAINING_TASK_TITLE, IndividualTrainingPlan, IndividualTrainingTask,
    Workspace,
};
use crate::storage::{Result, invalid, stored};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Serialize, de::DeserializeOwned};
use std::collections::HashMap;

pub(crate) type PlansByCycle = HashMap<String, Vec<IndividualTrainingPlan>>;

pub(crate) fn migrate(transaction: &Transaction<'_>) -> Result<()> {
    transaction.execute_batch(
        "CREATE TABLE individual_training_plans (
            id TEXT NOT NULL PRIMARY KEY,
            cycle_id TEXT NOT NULL,
            ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
            name TEXT NOT NULL,
            bow_class TEXT NOT NULL CHECK(length(bow_class) <= 120),
            age_class TEXT NOT NULL,
            UNIQUE(cycle_id, ordinal),
            UNIQUE(cycle_id, name)
        ) STRICT;
        CREATE TABLE individual_training_tasks (
            id TEXT NOT NULL PRIMARY KEY,
            plan_id TEXT NOT NULL REFERENCES individual_training_plans(id) ON DELETE CASCADE,
            ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
            start_date TEXT,
            end_date TEXT,
            arrow_count INTEGER CHECK(arrow_count BETWEEN 0 AND 5000),
            description TEXT NOT NULL,
            session_type TEXT NOT NULL,
            status TEXT NOT NULL,
            UNIQUE(plan_id, ordinal)
        ) STRICT;",
    )?;
    Ok(())
}

pub(crate) fn migrate_unit_types(transaction: &Transaction<'_>) -> Result<()> {
    let mut statement =
        transaction.prepare("SELECT DISTINCT session_type FROM individual_training_tasks")?;
    let codes = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut update = transaction.prepare(
        "UPDATE individual_training_tasks SET session_type = ?1 WHERE session_type = ?2",
    )?;
    for old in codes {
        let current = crate::content_categories::current_code(&old);
        if current != old {
            update.execute(params![current, old])?;
        }
    }
    Ok(())
}

// Use the wire codes for enum columns to keep the repository and DTOs aligned.
fn code(value: &impl Serialize) -> Result<String> {
    match serde_json::to_value(value) {
        Ok(serde_json::Value::String(code)) => Ok(code),
        _ => Err(invalid("Ungültiger Typ im Individualtraining.")),
    }
}

fn from_code<T: DeserializeOwned>(value: String) -> Result<T> {
    serde_json::from_value(serde_json::Value::String(value))
        .map_err(|error| stored(&format!("Ungültiger Typ im Individualtraining: {error}")))
}

fn row_error(error: rusqlite::Error) -> crate::storage::AppError {
    stored(&format!(
        "Ungültige gespeicherte Individualtrainings: {error}"
    ))
}

pub(crate) fn load(connection: &Connection) -> Result<PlansByCycle> {
    let titles_json: Option<String> = connection
        .query_row(
            "SELECT payload -> '$.individualTrainingTaskTitles' FROM documents WHERE id=1",
            [],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();
    let mut titles: HashMap<String, String> = match titles_json {
        Some(json) => serde_json::from_str(&json)
            .map_err(|error| stored(&format!("Ungültige gespeicherte Aufgabentitel: {error}")))?,
        None => HashMap::new(),
    };
    let mut tasks_by_plan: HashMap<String, Vec<IndividualTrainingTask>> = HashMap::new();
    let mut query = connection.prepare(
        "SELECT plan_id, ordinal, id, start_date, end_date, arrow_count, description,
                session_type, status
         FROM individual_training_tasks ORDER BY plan_id, ordinal",
    )?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let tasks = tasks_by_plan
            .entry(row.get(0).map_err(row_error)?)
            .or_default();
        let ordinal: i64 = row.get(1).map_err(row_error)?;
        if usize::try_from(ordinal).ok() != Some(tasks.len()) {
            return Err(stored(
                "Ungültige Aufgabenreihenfolge im Individualtraining.",
            ));
        }
        let id: String = row.get(2).map_err(row_error)?;
        let title = titles
            .remove(&id)
            .unwrap_or_else(|| DEFAULT_INDIVIDUAL_TRAINING_TASK_TITLE.into());
        tasks.push(IndividualTrainingTask {
            id,
            title,
            start_date: row.get(3).map_err(row_error)?,
            end_date: row.get(4).map_err(row_error)?,
            arrow_count: row.get(5).map_err(row_error)?,
            description: row.get(6).map_err(row_error)?,
            session_type: from_code(row.get(7).map_err(row_error)?)?,
            status: from_code(row.get(8).map_err(row_error)?)?,
        });
    }
    if !titles.is_empty() {
        return Err(stored("Gespeicherter Titel ohne zugehörige Aufgabe."));
    }

    let mut plans_by_cycle: PlansByCycle = HashMap::new();
    let mut query = connection.prepare(
        "SELECT cycle_id, ordinal, id, name, bow_class, age_class
         FROM individual_training_plans ORDER BY cycle_id, ordinal",
    )?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let plans = plans_by_cycle
            .entry(row.get(0).map_err(row_error)?)
            .or_default();
        let ordinal: i64 = row.get(1).map_err(row_error)?;
        if usize::try_from(ordinal).ok() != Some(plans.len()) {
            return Err(stored("Ungültige Planreihenfolge im Individualtraining."));
        }
        let id = row.get(2).map_err(row_error)?;
        plans.push(IndividualTrainingPlan {
            tasks: tasks_by_plan.remove(&id).unwrap_or_default(),
            id,
            name: row.get(3).map_err(row_error)?,
            bow_class: row.get(4).map_err(row_error)?,
            age_class: from_code(row.get(5).map_err(row_error)?)?,
        });
    }
    if !tasks_by_plan.is_empty() {
        return Err(stored("Aufgabe ohne zugehörigen Individualtrainingsplan."));
    }
    Ok(plans_by_cycle)
}

pub(crate) fn attach(workspace: &mut Workspace, mut plans: PlansByCycle) -> Result<()> {
    for cycle in &mut workspace.cycles {
        if !cycle.individual_plans.is_empty() {
            return Err(stored(
                "Individualtrainings im lokalen Dokument statt in den Trainingstabellen.",
            ));
        }
        cycle.individual_plans = plans.remove(&cycle.id).unwrap_or_default();
    }
    if !plans.is_empty() {
        return Err(stored(
            "Individualtrainingsplan ohne zugehörigen Makrozyklus.",
        ));
    }
    Ok(())
}

/// Reconcile the changed cycle collections in the same transaction as the workspace revision.
pub(crate) fn replace_changed(
    transaction: &Transaction<'_>,
    previous: &PlansByCycle,
    workspace: &Workspace,
) -> Result<()> {
    let current: HashMap<_, _> = workspace
        .cycles
        .iter()
        .filter(|cycle| !cycle.individual_plans.is_empty())
        .map(|cycle| (cycle.id.as_str(), &cycle.individual_plans))
        .collect();
    // Remove all outdated rows first so task IDs can move between cycles in one write.
    let mut delete =
        transaction.prepare("DELETE FROM individual_training_plans WHERE cycle_id=?1")?;
    for (cycle_id, old) in previous {
        if current.get(cycle_id.as_str()).copied() != Some(old) {
            delete.execute([cycle_id])?;
        }
    }
    let mut insert_plan = transaction.prepare(
        "INSERT INTO individual_training_plans (id, cycle_id, ordinal, name, bow_class, age_class)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?;
    let mut insert_task = transaction.prepare(
        "INSERT INTO individual_training_tasks (id, plan_id, ordinal, start_date, end_date,
                arrow_count, description, session_type, status)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
    )?;
    for (cycle_id, plans) in current {
        if previous.get(cycle_id) == Some(plans) {
            continue;
        }
        for (ordinal, plan) in plans.iter().enumerate() {
            insert_plan.execute(params![
                plan.id,
                cycle_id,
                ordinal as i64,
                plan.name,
                plan.bow_class,
                code(&plan.age_class)?,
            ])?;
            for (ordinal, task) in plan.tasks.iter().enumerate() {
                insert_task.execute(params![
                    task.id,
                    plan.id,
                    ordinal as i64,
                    task.start_date,
                    task.end_date,
                    task.arrow_count,
                    task.description,
                    code(&task.session_type)?,
                    code(&task.status)?,
                ])?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn fixture_plans() -> Vec<IndividualTrainingPlan> {
    serde_json::from_value(serde_json::json!([{
        "id": "individual-archer",
        "name": "Jörg",
        "bowClass": "Recurve",
        "ageClass": "schuelerA",
        "tasks": [
            {
                "id": "individual-task-a",
                "title": "Haltung und Anker",
                "startDate": "2026-07-14",
                "endDate": null,
                "arrowCount": 0,
                "description": "Linie halten",
                "sessionType": "WKT",
                "status": "open"
            },
            {
                "id": "individual-task-b",
                "startDate": null,
                "endDate": "2026-07-12",
                "arrowCount": null,
                "description": "Lösen üben",
                "sessionType": "ET",
                "status": "started"
            }
        ]
    }]))
    .unwrap()
}
