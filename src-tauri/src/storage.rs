use crate::{content_categories, individual_training, models::*, session_types, training_areas};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
};

pub(crate) const CONTENT_PDF_LIMIT: usize = 1_000_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorCode {
    InvalidInput,
    Conflict,
    Storage,
    InvalidStoredValue,
}
#[derive(Debug, Clone, Serialize)]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
}
pub type Result<T> = std::result::Result<T, AppError>;
pub(crate) fn invalid(message: &str) -> AppError {
    AppError {
        code: ErrorCode::InvalidInput,
        message: message.into(),
    }
}
pub(crate) fn stored(message: &str) -> AppError {
    AppError {
        code: ErrorCode::InvalidStoredValue,
        message: message.into(),
    }
}
impl From<rusqlite::Error> for AppError {
    fn from(error: rusqlite::Error) -> Self {
        Self {
            code: ErrorCode::Storage,
            message: format!("Lokale Datenbank: {error}"),
        }
    }
}
impl From<std::io::Error> for AppError {
    fn from(error: std::io::Error) -> Self {
        Self {
            code: ErrorCode::Storage,
            message: format!("Lokale Datei: {error}"),
        }
    }
}

/// Private persistence model. The schema version is never exposed as a domain field.
struct StoredDocument {
    schema_version: u32,
    revision: i64,
    payload: String,
}
fn from_document(
    document: StoredDocument,
    plans: Option<individual_training::PlansByCycle>,
) -> Result<Snapshot> {
    from_document_with_catalog(document, plans, true)
}

fn from_document_with_catalog(
    document: StoredDocument,
    plans: Option<individual_training::PlansByCycle>,
    current_catalog: bool,
) -> Result<Snapshot> {
    if document.schema_version != 2 {
        return Err(stored("Nicht unterstützte Datenbankversion."));
    }
    let mut payload = normalized_payload_value(&document.payload, current_catalog)?;
    if plans.is_some()
        && let Some(object) = payload.as_object_mut()
    {
        object.remove("individualTrainingTaskTitles");
    }
    let mut workspace: Workspace = serde_json::from_value(payload)
        .map_err(|e| stored(&format!("Ungültige gespeicherte Daten: {e}")))?;
    if let Some(plans) = plans {
        individual_training::attach(&mut workspace, plans)?;
    }
    validate(&workspace).map_err(|e| stored(&e.message))?;
    Ok(Snapshot {
        revision: u64::try_from(document.revision)
            .ok()
            .filter(|r| *r <= 9_007_199_254_740_991)
            .ok_or_else(|| stored("Ungültige gespeicherte Revision."))
            .map_err(|_| stored("Ungültige gespeicherte Revision."))?,
        workspace,
        session_types: Vec::new(),
        training_areas: Vec::new(),
        unit_types: Vec::new(),
    })
}
/// Upgrades the former fixed VP1/VP2/WP/UWV/UEP records before strict serde validation.
fn normalize_payload(payload: &str) -> Result<String> {
    serde_json::to_string(&normalized_payload_value(payload, false)?)
        .map_err(|e| stored(&e.to_string()))
}

fn normalized_payload_value(payload: &str, current_catalog: bool) -> Result<serde_json::Value> {
    let mut value: serde_json::Value = serde_json::from_str(payload)
        .map_err(|e| stored(&format!("Ungültige gespeicherte Daten: {e}")))?;
    normalize_workspace(&mut value, current_catalog);
    Ok(value)
}
pub(crate) fn normalize_workspace_value(value: &mut serde_json::Value) {
    normalize_workspace(value, true);
}

fn normalize_workspace(value: &mut serde_json::Value, current_catalog: bool) {
    // Retire the exclusive game kind: existing games support both forms.
    if let Some(games) = value
        .get_mut("games")
        .and_then(serde_json::Value::as_array_mut)
    {
        for game in games {
            if let Some(game) = game.as_object_mut()
                && game.remove("kind").is_some()
            {
                game.insert("single".into(), true.into());
                game.insert("team".into(), true.into());
            }
        }
    }
    normalize_training_types(value, current_catalog);
    if let Some(cycles) = value
        .get_mut("cycles")
        .and_then(serde_json::Value::as_array_mut)
    {
        for cycle in cycles {
            if let Some(cycle) = cycle.as_object_mut() {
                cycle.remove("materialChanges");
            }
            let Some(planning) = cycle
                .get_mut("planning")
                .and_then(serde_json::Value::as_object_mut)
            else {
                continue;
            };
            planning.remove("materialLookbackDays");
            if planning.contains_key("phases") {
                if let Some(phases) = planning
                    .get_mut("phases")
                    .and_then(serde_json::Value::as_array_mut)
                {
                    for phase in phases {
                        if let Some(entry) = phase.as_object_mut() {
                            entry.remove("simulationPercent");
                            if let Some(capabilities) = entry
                                .get_mut("capabilities")
                                .and_then(serde_json::Value::as_object_mut)
                            {
                                capabilities.remove("simulationWarning");
                                capabilities.remove("materialWarning");
                            }
                        }
                    }
                }
                continue;
            }
            let weights = planning.remove("weights").unwrap_or_default();
            let profiles = planning.remove("profiles").unwrap_or_default();
            let uwv_days = planning.remove("uwvDays").unwrap_or(serde_json::json!(14));
            planning.remove("vp1SimulationPercent");
            let mut phases = Vec::new();
            for (code, label, display_order, proposal_order, role, weight, caps, max_days) in [
                (
                    "VP1",
                    "VP1 · Vorbereitungsphase 1",
                    1,
                    1,
                    "preparation",
                    2,
                    serde_json::json!({"proposal":true,"targetCompetition":false,"specificContentWarning":false,"volumeDeclineWarning":false}),
                    serde_json::Value::Null,
                ),
                (
                    "VP2",
                    "VP2 · Vorbereitungsphase 2",
                    2,
                    2,
                    "preparation",
                    3,
                    serde_json::json!({"proposal":true,"targetCompetition":false,"specificContentWarning":false,"volumeDeclineWarning":false}),
                    serde_json::Value::Null,
                ),
                (
                    "WP",
                    "WP · Wettkampfphase",
                    3,
                    3,
                    "work",
                    2,
                    serde_json::json!({"proposal":true,"targetCompetition":false,"specificContentWarning":true,"volumeDeclineWarning":false}),
                    serde_json::Value::Null,
                ),
                (
                    "UWV",
                    "UWV · Unmittelbare Wettkampfvorbereitung",
                    4,
                    4,
                    "peak",
                    1,
                    serde_json::json!({"proposal":true,"targetCompetition":true,"specificContentWarning":true,"volumeDeclineWarning":true}),
                    uwv_days.clone(),
                ),
                (
                    "UEP",
                    "UEP · Übergangsphase",
                    5,
                    5,
                    "transition",
                    1,
                    serde_json::json!({"proposal":true,"targetCompetition":false,"specificContentWarning":false,"volumeDeclineWarning":false}),
                    serde_json::Value::Null,
                ),
            ] {
                let profile = profiles.get(code).cloned().unwrap_or_else(
                    || serde_json::json!({"volume":1,"intensity":1,"competitionSpecificity":1}),
                );
                let proposal_weight = weights
                    .get(code)
                    .cloned()
                    .unwrap_or(serde_json::json!(weight));
                phases.push(serde_json::json!({"code":code,"label":label,"displayOrder":display_order,"proposalOrder":proposal_order,"role":role,"proposalWeight":proposal_weight,"profile":profile,"capabilities":caps,"maxDays":max_days}));
            }
            planning.insert("phases".into(), serde_json::Value::Array(phases));
        }
    }
    if let Some(planning) = value
        .get_mut("planningTemplate")
        .and_then(serde_json::Value::as_object_mut)
    {
        planning.remove("materialLookbackDays");
        if let Some(phases) = planning
            .get_mut("phases")
            .and_then(serde_json::Value::as_array_mut)
        {
            for phase in phases {
                if let Some(capabilities) = phase
                    .get_mut("capabilities")
                    .and_then(serde_json::Value::as_object_mut)
                {
                    capabilities.remove("materialWarning");
                }
            }
        }
    }
    if value.get("planningTemplate").is_none()
        && let Some(template) = value
            .get("cycles")
            .and_then(serde_json::Value::as_array)
            .and_then(|cycles| cycles.first())
            .and_then(|cycle| cycle.get("planning"))
            .cloned()
    {
        value["planningTemplate"] = template;
    }
}

/// Converts historical training type values before deserialization.
fn normalize_training_types(value: &mut serde_json::Value, current_catalog: bool) {
    fn normalize_type(value: &mut serde_json::Value) {
        let Some(session_type) = value.as_str() else {
            return;
        };
        let canonical = match session_type {
            "technique" => "BAT",
            "volume" => "GT",
            "bowStrength" => "KAT",
            "specificCoordination" => "KT",
            "specificConditioning" => "KNT",
            "competitionTraining" => "BAT-WE",
            "simulation" | "diagnostic" | "competition" => "LK",
            "athletic" | "recovery" => "AT",
            "mental" => "MT",
            "material" => "M-T",
            _ => return,
        };
        *value = serde_json::Value::String(canonical.into());
    }

    fn normalize_contents(owner: &mut serde_json::Value, current_catalog: bool) {
        let Some(blocks) = owner
            .get_mut("contents")
            .and_then(serde_json::Value::as_array_mut)
        else {
            return;
        };
        for block in blocks {
            if let Some(code) = block.get("category").and_then(serde_json::Value::as_str) {
                let canonical = if current_catalog {
                    content_categories::current_code(code)
                } else {
                    content_categories::canonical_code(code)
                };
                if canonical != code {
                    block["category"] = canonical.into();
                }
            }
        }
    }

    fn normalize_owner(owner: &mut serde_json::Value, current_catalog: bool) {
        if let Some(value) = owner.get_mut("sessionType") {
            normalize_type(value);
        }
        normalize_contents(owner, current_catalog);
    }

    let normalize_session = |session: &mut serde_json::Value| {
        normalize_owner(session, current_catalog);
        if let Some(baseline) = session.get_mut("generationBaseline") {
            normalize_owner(baseline, current_catalog);
        }
    };

    if let Some(cycles) = value
        .get_mut("cycles")
        .and_then(serde_json::Value::as_array_mut)
    {
        for cycle in cycles {
            let Some(cycle) = cycle.as_object_mut() else {
                continue;
            };
            if let Some(slots) = cycle
                .get_mut("slots")
                .and_then(serde_json::Value::as_array_mut)
            {
                for slot in slots {
                    if let Some(value) = slot.get_mut("sessionType") {
                        normalize_type(value);
                    }
                }
            }
            if current_catalog
                && let Some(plans) = cycle
                    .get_mut("individualPlans")
                    .and_then(serde_json::Value::as_array_mut)
            {
                for plan in plans {
                    if let Some(tasks) = plan
                        .get_mut("tasks")
                        .and_then(serde_json::Value::as_array_mut)
                    {
                        for task in tasks {
                            if let Some(value) = task.get_mut("sessionType") {
                                normalize_type(value);
                                if let Some(code) = value.as_str() {
                                    *value = content_categories::current_code(code).into();
                                }
                            }
                        }
                    }
                }
            }
            if let Some(sessions) = cycle
                .get_mut("sessions")
                .and_then(serde_json::Value::as_array_mut)
            {
                for session in sessions {
                    normalize_session(session);
                }
            }
        }
    }
    if let Some(templates) = value
        .get_mut("templates")
        .and_then(serde_json::Value::as_array_mut)
    {
        for template in templates {
            normalize_owner(template, current_catalog);
        }
    }
}
fn normalize_unit_types_for_write(workspace: &mut Workspace) -> Result<()> {
    fn normalize_blocks(blocks: &mut [Content]) {
        for block in blocks {
            let code = content_categories::current_code(&block.category);
            if code != block.category {
                block.category = code.into();
            }
        }
    }
    for template in &mut workspace.templates {
        normalize_blocks(&mut template.contents);
    }
    for cycle in &mut workspace.cycles {
        for session in &mut cycle.sessions {
            normalize_blocks(&mut session.contents);
            if let Some(baseline) = &mut session.generation_baseline {
                normalize_blocks(&mut baseline.contents);
            }
        }
        for task in cycle
            .individual_plans
            .iter_mut()
            .flat_map(|plan| &mut plan.tasks)
        {
            let code = content_categories::current_code(task.session_type.as_str());
            if code != task.session_type.as_str() {
                task.session_type = SessionType::try_from(code.to_owned()).map_err(invalid)?;
            }
        }
    }
    Ok(())
}

fn to_payload(workspace: &Workspace) -> Result<String> {
    validate(workspace)?;
    let payload = serde_json::to_string(workspace).map_err(|e| invalid(&e.to_string()))?;
    if payload.len() > 200 * 1024 * 1024 {
        return Err(invalid(
            "Der lokale Datenbestand darf maximal 200 MiB umfassen.",
        ));
    }
    Ok(payload)
}

fn to_live_payload(workspace: &mut Workspace) -> Result<String> {
    // Apply the workspace size limit before detaching the palette and individual plans.
    to_payload(workspace)?;
    let colors = std::mem::take(&mut workspace.session_type_colors);
    let area_colors = std::mem::take(&mut workspace.training_area_colors);
    let plans: Vec<_> = workspace
        .cycles
        .iter_mut()
        .map(|cycle| std::mem::take(&mut cycle.individual_plans))
        .collect();
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct LivePayload<'a> {
        #[serde(flatten)]
        workspace: &'a Workspace,
        #[serde(skip_serializing_if = "BTreeMap::is_empty")]
        individual_training_task_titles: BTreeMap<&'a str, &'a str>,
    }
    let payload = serde_json::to_string(&LivePayload {
        workspace,
        individual_training_task_titles: plans
            .iter()
            .flatten()
            .flat_map(|plan| &plan.tasks)
            .filter(|task| task.title != DEFAULT_INDIVIDUAL_TRAINING_TASK_TITLE)
            .map(|task| (task.id.as_str(), task.title.as_str()))
            .collect(),
    })
    .map_err(|error| invalid(&error.to_string()));
    workspace.session_type_colors = colors;
    workspace.training_area_colors = area_colors;
    for (cycle, plans) in workspace.cycles.iter_mut().zip(plans) {
        cycle.individual_plans = plans;
    }
    payload
}
pub(crate) fn content_blocks_with_owner(
    workspace: &Workspace,
) -> impl Iterator<Item = (&'static str, &str, &Content)> {
    workspace
        .templates
        .iter()
        .flat_map(|template| {
            template
                .contents
                .iter()
                .map(|block| ("template", template.id.as_str(), block))
        })
        .chain(
            workspace
                .cycles
                .iter()
                .flat_map(|cycle| &cycle.sessions)
                .flat_map(|session| {
                    let id = session.id.as_str();
                    session
                        .contents
                        .iter()
                        .map(move |block| ("session", id, block))
                        .chain(
                            session
                                .generation_baseline
                                .iter()
                                .flat_map(|baseline| &baseline.contents)
                                .map(move |block| ("baseline", id, block)),
                        )
                }),
        )
}

fn content_blocks(workspace: &Workspace) -> impl Iterator<Item = &Content> {
    content_blocks_with_owner(workspace).map(|(_, _, block)| block)
}

pub(crate) fn validate_portable_content_attachments(workspace: &Workspace) -> Result<()> {
    let mut attachments = HashMap::new();
    for attachment in content_blocks(workspace).filter_map(|block| block.attachment.as_ref()) {
        let bytes = attachment
            .bytes
            .as_ref()
            .ok_or_else(|| invalid("PDF-Anlage fehlt im Paket."))?;
        validate_content_pdf(&attachment.filename, bytes)?;
        if let Some(previous) = attachments.insert(&attachment.id, bytes) {
            require(previous == bytes, "Widersprüchliche PDF-Daten.")?;
        }
    }
    Ok(())
}

fn attachments_mut(workspace: &mut Workspace) -> impl Iterator<Item = &mut GameAttachment> {
    let templates = workspace.templates.iter_mut().flat_map(|t| &mut t.contents);
    let sessions = workspace
        .cycles
        .iter_mut()
        .flat_map(|c| &mut c.sessions)
        .flat_map(|s| {
            s.contents.iter_mut().chain(
                s.generation_baseline
                    .iter_mut()
                    .flat_map(|b| &mut b.contents),
            )
        });
    workspace
        .games
        .iter_mut()
        .flat_map(|g| &mut g.attachments)
        .chain(
            templates
                .chain(sessions)
                .filter_map(|block| block.attachment.as_mut()),
        )
}

pub(crate) fn validate_content_pdf(filename: &str, bytes: &[u8]) -> Result<()> {
    require(
        bytes.len() <= CONTENT_PDF_LIMIT,
        "Anlagen dürfen höchstens 1 MB groß sein.",
    )?;
    crate::games::validate_attachment(filename, bytes)
}

#[cfg(test)]
fn hydrate_attachments(connection: &Connection, workspace: &mut Workspace) -> Result<()> {
    let mut statement = connection.prepare("SELECT bytes FROM game_attachments WHERE id=?1")?;
    for attachment in attachments_mut(workspace) {
        attachment.bytes = Some(statement.query_row([&attachment.id], |row| row.get(0))?);
    }
    Ok(())
}

fn without_attachment_bytes(workspace: &Workspace) -> (Workspace, Vec<AttachmentBytes>) {
    let mut workspace = workspace.clone();
    let attachments = attachments_mut(&mut workspace)
        .filter_map(|attachment| {
            attachment.bytes.take().map(|bytes| AttachmentBytes {
                id: attachment.id.clone(),
                bytes,
            })
        })
        .collect();
    (workspace, attachments)
}
pub fn valid_date(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 10
        || b[4] != b'-'
        || b[7] != b'-'
        || !b
            .iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
    {
        return false;
    }
    let year: u32 = value[0..4].parse().unwrap_or(0);
    let month: u32 = value[5..7].parse().unwrap_or(0);
    let day: u32 = value[8..10].parse().unwrap_or(0);
    let leap = year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400));
    let max = match month {
        2 => {
            if leap {
                29
            } else {
                28
            }
        }
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    };
    year > 0 && day > 0 && day <= max
}
fn monday(date: &str) -> bool {
    let mut year: i32 = date[..4].parse().unwrap();
    let month: usize = date[5..7].parse().unwrap();
    let day: i32 = date[8..].parse().unwrap();
    if month < 3 {
        year -= 1;
    }
    (year + year / 4 - year / 100
        + year / 400
        + [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4][month - 1]
        + day)
        % 7
        == 1
}
fn valid_time(value: &str) -> bool {
    let b = value.as_bytes();
    b.len() == 5
        && b[2] == b':'
        && [b[0], b[1], b[3], b[4]].iter().all(u8::is_ascii_digit)
        && value[..2].parse::<u32>().unwrap_or(99) < 24
        && value[3..].parse::<u32>().unwrap_or(99) < 60
}
fn require(ok: bool, message: &str) -> Result<()> {
    if ok { Ok(()) } else { Err(invalid(message)) }
}
fn identifier<'a>(value: &'a str, ids: &mut HashSet<&'a str>) -> Result<()> {
    require(
        !value.is_empty() && value.len() <= 128 && ids.insert(value),
        "Leere oder doppelte Kennung.",
    )
}
fn trim_individual_training_text(value: &str) -> &str {
    // Match JavaScript String.trim() in the editor and transfer use case.
    value.trim_matches(|c: char| (c.is_whitespace() && c != '\u{0085}') || c == '\u{FEFF}')
}
fn validate_individual_training<'a>(
    plans: &'a [IndividualTrainingPlan],
    ids: &mut HashSet<&'a str>,
) -> Result<()> {
    let mut names = HashSet::new();
    for plan in plans {
        identifier(&plan.id, ids)?;
        let name = trim_individual_training_text(&plan.name);
        require(
            !name.is_empty() && names.insert(name) && plan.bow_class.chars().count() <= 120,
            "Ungültiger oder doppelter Schützenname oder ungültige Bogenklasse.",
        )?;
        for task in &plan.tasks {
            identifier(&task.id, ids)?;
            require(
                !trim_individual_training_text(&task.title).is_empty()
                    && task.title.chars().count() <= 120,
                "Der Aufgabentitel muss zwischen 1 und 120 Zeichen enthalten.",
            )?;
            require(
                task.arrow_count.is_none_or(|count| count <= 5000)
                    && task.start_date.as_deref().is_none_or(valid_date)
                    && task.end_date.as_deref().is_none_or(valid_date)
                    && task
                        .start_date
                        .as_ref()
                        .zip(task.end_date.as_ref())
                        .is_none_or(|(start, end)| start <= end),
                "Ungültige Aufgabe im Individualtraining.",
            )?;
        }
    }
    Ok(())
}
fn scale(value: Option<u32>) -> bool {
    value.is_none_or(|v| (1..=5).contains(&v))
}
fn contents<'a>(blocks: &'a [Content], ids: &mut HashSet<&'a str>) -> Result<()> {
    for block in blocks {
        identifier(&block.id, ids)?;
        require(
            scale(block.planned_load)
                && scale(block.actual_load)
                && block.areas.iter().collect::<HashSet<_>>().len() == block.areas.len(),
            "Ungültiges Inhaltsprofil.",
        )?;
        require(
            block.duration_minutes > 0
                && block
                    .start_offset_minutes
                    .checked_add(block.duration_minutes)
                    .is_some()
                && block.goals.chars().count() <= 300
                && block.notes.chars().count() <= 400
                && (!block.content.trim().is_empty() || block.category == "Spiel"),
            "Ungültiger Inhaltsblock.",
        )?;
    }
    Ok(())
}
/// Structural validation only: interval placement, training warnings and calculations live in Angular.
pub fn validate(workspace: &Workspace) -> Result<()> {
    require(
        training_areas::valid_colors(&workspace.training_area_colors),
        "Ungültige Farben für Trainingsbereiche.",
    )?;
    require(
        session_types::valid_colors(&workspace.session_type_colors),
        "Ungültige Farben der Einheitentypen.",
    )?;
    let mut ids = HashSet::new();
    let game_ids: HashSet<_> = workspace.games.iter().map(|g| &g.id).collect();
    for game in &workspace.games {
        identifier(&game.id, &mut ids)?;
        require(
            !game.name.trim().is_empty()
                && !game.description.trim().is_empty()
                && (game.single || game.team)
                && [
                    game.effort,
                    game.fun,
                    game.duration,
                    game.competition_proximity,
                ]
                .iter()
                .all(|v| (1..=5).contains(v)),
            "Ungültige Spielstammdaten oder Kennzahlen (1–5).",
        )?;
        for attachment in &game.attachments {
            identifier(&attachment.id, &mut ids)?;
            if let Some(bytes) = &attachment.bytes {
                crate::games::validate_attachment(&attachment.filename, bytes)?;
            } else {
                crate::games::validate_attachment_name(&attachment.filename)?;
            }
        }
    }
    let mut content_pdfs = HashMap::new();
    for block in content_blocks(workspace) {
        if let Some(attachment) = &block.attachment {
            if let Some(filename) = content_pdfs.insert(&attachment.id, &attachment.filename) {
                require(
                    filename == &attachment.filename,
                    "Widersprüchlicher PDF-Dateiname.",
                )?;
            } else {
                identifier(&attachment.id, &mut ids)?;
            }
            crate::games::validate_attachment_name(&attachment.filename)?;
            if let Some(bytes) = &attachment.bytes {
                validate_content_pdf(&attachment.filename, bytes)?;
            }
        }
        if let Some(game_id) = &block.game_id {
            require(
                block.category == "Spiel" && game_ids.contains(game_id),
                "Ungültiger Spielbezug.",
            )?;
        }
    }
    let template_ids: HashSet<_> = workspace.templates.iter().map(|t| &t.id).collect();
    for cycle in &workspace.cycles {
        identifier(&cycle.id, &mut ids)?;
        validate_individual_training(&cycle.individual_plans, &mut ids)?;
        require(
            !cycle.name.trim().is_empty()
                && valid_date(&cycle.start_date)
                && valid_date(&cycle.end_date),
            "Ungültige Makrozyklus-Stammdaten.",
        )?;
        let competition_ids: HashSet<_> = cycle.competitions.iter().map(|c| &c.id).collect();
        require(
            cycle
                .competitions
                .iter()
                .any(|c| c.id == cycle.main_competition_id && c.priority == Priority::A),
            "Hauptwettkampf muss ein vorhandener A-Wettkampf sein.",
        )?;
        for competition in &cycle.competitions {
            identifier(&competition.id, &mut ids)?;
            require(
                !competition.name.trim().is_empty() && valid_date(&competition.date),
                "Ungültiger Wettkampf.",
            )?;
        }
        let config = &cycle.planning;
        require(
            !config.phases.is_empty()
                && [
                    config.short_cycle_days,
                    config.close_peak_days,
                    config.recovery_lookback_days,
                    config.long_season_days,
                ]
                .iter()
                .all(|v| *v > 0 && *v <= 3660)
                && (1..=5).contains(&config.hard_intensity)
                && config.consecutive_hard_sessions > 0
                && config.load_rise_weeks > 0
                && {
                    let mut codes = HashSet::new();
                    let mut display_orders = HashSet::new();
                    let mut proposal_orders = HashSet::new();
                    config.phases.iter().all(|phase| {
                        !phase.code.trim().is_empty()
                            && !phase.label.trim().is_empty()
                            && phase.display_order > 0
                            && phase.proposal_order > 0
                            && phase.proposal_weight > 0
                            && phase.proposal_weight <= 3660
                            && codes.insert(&phase.code)
                            && display_orders.insert(phase.display_order)
                            && proposal_orders.insert(phase.proposal_order)
                            && scale(phase.profile.volume)
                            && scale(phase.profile.intensity)
                            && scale(phase.profile.competition_specificity)
                            && phase.max_days.is_none_or(|v| v > 0 && v <= 3660)
                    }) && config.phases.iter().any(|phase| {
                        phase.role == PhaseRole::Peak && phase.capabilities.target_competition
                    })
                },
            "Ungültige Planungskonfiguration.",
        )?;
        let phase_codes: HashSet<_> = config.phases.iter().map(|phase| &phase.code).collect();
        require(
            cycle
                .mesocycles
                .iter()
                .all(|mesocycle| phase_codes.contains(&mesocycle.r#type)),
            "Mesozyklus verweist auf eine unbekannte Phase.",
        )?;
        let mut mondays = HashSet::new();
        for week in &cycle.weeks {
            require(
                valid_date(&week.monday) && monday(&week.monday) && mondays.insert(&week.monday),
                "Ungültige oder doppelte Montagwoche.",
            )?;
        }
        for goal in &cycle.goals {
            identifier(&goal.id, &mut ids)?;
            let valid_reference = match goal.scope {
                GoalScope::Macrocycle => goal.reference == cycle.id,
                GoalScope::Mesocycle => cycle.mesocycles.iter().any(|m| m.id == goal.reference),
                GoalScope::Session => cycle.sessions.iter().any(|s| s.id == goal.reference),
                GoalScope::Week => cycle.weeks.iter().any(|w| w.monday == goal.reference),
            };
            require(
                valid_reference
                    && !goal.description.trim().is_empty()
                    && goal.target_value.is_none_or(f64::is_finite),
                "Ungültiges Trainingsziel oder Verweis.",
            )?;
        }
        let phase_ids: HashSet<_> = cycle.mesocycles.iter().map(|m| &m.id).collect();
        let slot_ids: HashSet<_> = cycle.slots.iter().map(|s| &s.id).collect();
        for phase in &cycle.mesocycles {
            identifier(&phase.id, &mut ids)?;
            let mut targeted_areas = HashSet::new();
            let mut total_hundredths = 0.0;
            for target in &phase.training_area_targets {
                let hundredths = target.percent * 100.0;
                let rounded = hundredths.round();
                require(
                    training_areas::exists(&target.training_area_id)
                        && targeted_areas.insert(&target.training_area_id)
                        && (0.0..=100.0).contains(&target.percent)
                        && (hundredths - rounded).abs() < 1e-9,
                    "Ungültiger Zielwert für einen Trainingsbereich.",
                )?;
                total_hundredths += rounded;
            }
            require(
                total_hundredths <= 10_000.0,
                "Die Zielwerte eines Mesozyklus dürfen zusammen höchstens 100 % ergeben.",
            )?;
            require(
                phase
                    .default_template_id
                    .as_ref()
                    .is_none_or(|id| template_ids.contains(id))
                    && !phase.name.trim().is_empty()
                    && valid_date(&phase.start_date)
                    && valid_date(&phase.end_date)
                    && phase.legacy_arrow_count.is_none_or(|v| v <= 100)
                    && scale(phase.competition_specificity)
                    && scale(phase.volume)
                    && scale(phase.intensity)
                    && phase.sequence_number.is_none_or(|v| v > 0)
                    && phase
                        .target_competition_id
                        .as_ref()
                        .is_none_or(|id| competition_ids.contains(id)),
                "Ungültiger Mesozyklus.",
            )?;
        }
        for period in &cycle.periods {
            identifier(&period.id, &mut ids)?;
            require(
                !period.name.trim().is_empty()
                    && valid_date(&period.start_date)
                    && valid_date(&period.end_date),
                "Ungültiger Sonderzeitraum.",
            )?;
        }
        for slot in &cycle.slots {
            identifier(&slot.id, &mut ids)?;
            require(
                slot.weekday <= 6
                    && valid_time(&slot.start_time)
                    && slot.default_duration > 0
                    && (slot.valid_from.is_empty() || valid_date(&slot.valid_from))
                    && (slot.valid_until.is_empty() || valid_date(&slot.valid_until)),
                "Ungültiger Trainingsslot.",
            )?;
        }
        for period in &cycle.periods {
            require(
                period
                    .duration_percent
                    .is_none_or(|v| (1..=100).contains(&v))
                    && period.retained_slot_ids.as_ref().is_none_or(|values| {
                        values.iter().all(|id| slot_ids.contains(id))
                            && values.iter().collect::<HashSet<_>>().len() == values.len()
                    }),
                "Ungültige Ferienreduktion.",
            )?;
        }
        let mut origins = HashSet::new();
        for session in &cycle.sessions {
            if let Some(baseline) = &session.generation_baseline {
                require(
                    valid_date(&baseline.date)
                        && valid_time(&baseline.start_time)
                        && baseline.planned_duration > 0
                        && scale(baseline.volume)
                        && scale(baseline.intensity)
                        && scale(baseline.competition_specificity),
                    "Ungültiger Generierungsstand.",
                )?;
                // Snapshot IDs and former phase references are historical metadata,
                // not additional live entities or foreign keys.
                contents(&baseline.contents, &mut HashSet::new())?;
            }
            identifier(&session.id, &mut ids)?;
            require(
                valid_date(&session.date)
                    && valid_time(&session.start_time)
                    && session.planned_duration > 0
                    && scale(session.volume)
                    && scale(session.intensity)
                    && scale(session.competition_specificity)
                    && session.subjective_load.is_none_or(|v| v <= 10)
                    && session.areas.iter().collect::<HashSet<_>>().len() == session.areas.len()
                    && session
                        .original_plan
                        .as_ref()
                        .is_none_or(|p| p.duration > 0),
                "Ungültige Trainingseinheit.",
            )?;
            require(
                session
                    .meso_cycle_id
                    .as_ref()
                    .is_none_or(|id| phase_ids.contains(id))
                    && session
                        .source_training_slot_id
                        .as_ref()
                        .is_none_or(|id| slot_ids.contains(id)),
                "Einheit verweist auf eine nicht vorhandene Phase oder einen Slot.",
            )?;
            require(
                !session.occurrence_key.is_empty() && origins.insert(&session.occurrence_key),
                "Doppelter oder fehlender Generierungsursprung.",
            )?;
            contents(&session.contents, &mut ids)?;
        }
        let mut exclusions = HashSet::new();
        for exclusion in &cycle.exclusions {
            require(
                !exclusion.is_empty()
                    && exclusions.insert(exclusion)
                    && !origins.contains(exclusion),
                "Doppelte oder widersprüchliche Generierungsausschlüsse.",
            )?;
        }
    }
    for template in &workspace.templates {
        identifier(&template.id, &mut ids)?;
        require(
            !template.name.trim().is_empty()
                && template.default_duration > 0
                && scale(template.volume)
                && scale(template.intensity)
                && scale(template.competition_specificity)
                && template.areas.iter().collect::<HashSet<_>>().len() == template.areas.len(),
            "Ungültige Vorlage.",
        )?;
        contents(&template.contents, &mut ids)?;
    }
    Ok(())
}

/// Explicitly map the SQLite value: corrupt preferences must never become first-run defaults.
fn read_welcome_modal_version(connection: &Connection) -> Result<Option<u32>> {
    let value = connection
        .query_row(
            "SELECT welcome_modal_version FROM app_preferences WHERE id=1",
            [],
            |row| row.get::<_, rusqlite::types::Value>(0),
        )
        .optional()?;
    value
        .map(|value| match value {
            rusqlite::types::Value::Integer(version) => u32::try_from(version)
                .ok()
                .filter(|version| *version > 0)
                .ok_or_else(|| stored("Ungültige gespeicherte Version des Willkommensdialogs.")),
            _ => Err(stored(
                "Ungültige gespeicherte Version des Willkommensdialogs.",
            )),
        })
        .transpose()
}

fn document(connection: &Connection) -> Result<Option<StoredDocument>> {
    Ok(connection
        .query_row(
            "SELECT schema_version, revision, payload FROM documents WHERE id=1",
            [],
            |row| {
                Ok(StoredDocument {
                    schema_version: row.get(0)?,
                    revision: row.get(1)?,
                    payload: row.get(2)?,
                })
            },
        )
        .optional()?)
}
fn load_snapshot(connection: &Connection) -> Result<Snapshot> {
    let plans = individual_training::load(connection)?;
    let mut snapshot = match document(connection)? {
        Some(document) => from_document(document, Some(plans))?,
        None => {
            let mut workspace = Workspace::default();
            individual_training::attach(&mut workspace, plans)?;
            Snapshot {
                revision: 0,
                workspace,
                session_types: Vec::new(),
                training_areas: Vec::new(),
                unit_types: Vec::new(),
            }
        }
    };
    snapshot.session_types = session_types::load(connection, true)?;
    snapshot.training_areas = training_areas::load_areas(connection)?;
    snapshot.workspace.training_area_colors = snapshot
        .training_areas
        .iter()
        .map(|area| (area.id.clone(), area.color.clone()))
        .collect();
    snapshot.unit_types = training_areas::load_types(connection)?;
    snapshot.workspace.session_type_colors = session_types::colors(&snapshot.session_types)?;
    content_categories::verify(
        connection,
        &snapshot.workspace,
        type_refs(&snapshot.unit_types),
    )?;
    Ok(snapshot)
}
fn type_refs(types: &[training_areas::UnitType]) -> impl Iterator<Item = (&str, &str)> {
    types
        .iter()
        .map(|kind| (kind.code.as_str(), kind.id.as_str()))
}

fn legacy_type_refs(
    types: &[session_types::SessionTypeDefinition],
) -> impl Iterator<Item = (&str, &str)> {
    types
        .iter()
        .map(|kind| (kind.code.as_str(), kind.id.as_str()))
}

pub(crate) fn has_inline_attachments(workspace: &Workspace) -> bool {
    workspace
        .games
        .iter()
        .flat_map(|game| &game.attachments)
        .chain(content_blocks(workspace).filter_map(|block| block.attachment.as_ref()))
        .any(|attachment| attachment.bytes.is_some())
}

pub(crate) fn attachment_index(workspace: &Workspace) -> HashMap<&str, (&str, bool)> {
    workspace
        .games
        .iter()
        .flat_map(|game| &game.attachments)
        .map(|attachment| {
            (
                attachment.id.as_str(),
                (attachment.filename.as_str(), false),
            )
        })
        .chain(
            content_blocks(workspace)
                .filter_map(|block| block.attachment.as_ref())
                .map(|attachment| (attachment.id.as_str(), (attachment.filename.as_str(), true))),
        )
        .collect()
}

const SQLITE_SCHEMA_VERSION: u32 = 12;

fn migrate_training_areas(transaction: &rusqlite::Transaction<'_>) -> Result<()> {
    session_types::seed_if_empty(transaction)?;
    let legacy_types = session_types::load(transaction, false)?;
    let document_before = document(transaction)?;
    if let Some(document) = document_before {
        let payload = serde_json::to_string(&normalized_payload_value(&document.payload, true)?)
            .map_err(|error| stored(&error.to_string()))?;
        let plans = individual_training::load(transaction)?;
        let old = from_document_with_catalog(document, Some(plans), false)?;
        content_categories::verify(transaction, &old.workspace, legacy_type_refs(&legacy_types))?;
        transaction.execute("UPDATE documents SET payload = ?1 WHERE id = 1", [payload])?;
    }
    training_areas::migrate(transaction)?;
    individual_training::migrate_unit_types(transaction)?;
    if let Some(document) = document(transaction)? {
        let snapshot = from_document(document, Some(individual_training::load(transaction)?))?;
        let types = training_areas::load_types(transaction)?;
        content_categories::replace_changed(transaction, &snapshot.workspace, type_refs(&types))?;
    }
    Ok(())
}

pub struct Store {
    connection: Connection,
}
impl Store {
    pub fn open(path: &Path) -> Result<Self> {
        let connection = Connection::open(path)?;
        Self::from_connection(connection)
    }
    fn from_connection(mut connection: Connection) -> Result<Self> {
        connection.busy_timeout(std::time::Duration::from_secs(5))?;
        connection.pragma_update(None, "foreign_keys", true)?;
        let mut version: u32 = connection.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version > SQLITE_SCHEMA_VERSION {
            return Err(stored(
                "Die Datenbank stammt aus einer neueren Ankerzug-Version.",
            ));
        }
        if version == 0 {
            connection.execute_batch("BEGIN IMMEDIATE; CREATE TABLE documents (id INTEGER PRIMARY KEY CHECK(id=1), schema_version INTEGER NOT NULL CHECK(schema_version=2), revision INTEGER NOT NULL CHECK(revision >= 0), payload TEXT NOT NULL); CREATE TABLE recovery (id INTEGER PRIMARY KEY, schema_version INTEGER NOT NULL CHECK(schema_version=2), revision INTEGER NOT NULL, payload TEXT NOT NULL); CREATE TABLE game_attachments (id TEXT PRIMARY KEY, bytes BLOB NOT NULL); PRAGMA user_version=5; COMMIT;")?;
            version = 5;
        }
        if version == 1 {
            let transaction =
                connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let mut rows = Vec::new();
            {
                let mut statement = transaction
                    .prepare("SELECT id, schema_version, revision, payload FROM documents")?;
                for row in statement.query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, u32>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })? {
                    let (id, schema, revision, payload) = row?;
                    require(
                        schema == 1 && (0..=9_007_199_254_740_991).contains(&revision),
                        "Ungültige alte Dokumentversion.",
                    )
                    .map_err(|e| stored(&e.message))?;
                    let workspace =
                        crate::legacy::convert(&payload).map_err(|e| stored(&e.message))?;
                    rows.push((
                        id,
                        revision,
                        to_payload(&workspace).map_err(|e| stored(&e.message))?,
                    ));
                }
            }
            let mut recovery = Vec::new();
            {
                let mut statement =
                    transaction.prepare("SELECT id, revision, payload FROM recovery")?;
                for row in statement.query_map([], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })? {
                    let (id, revision, payload) = row?;
                    require(
                        (0..=9_007_199_254_740_991).contains(&revision),
                        "Ungültige Wiederherstellungsrevision.",
                    )
                    .map_err(|e| stored(&e.message))?;
                    let workspace =
                        crate::legacy::convert(&payload).map_err(|e| stored(&e.message))?;
                    recovery.push((
                        id,
                        revision,
                        to_payload(&workspace).map_err(|e| stored(&e.message))?,
                    ));
                }
            }
            transaction.execute_batch("ALTER TABLE documents RENAME TO documents_v1; ALTER TABLE recovery RENAME TO recovery_v1; CREATE TABLE documents (id INTEGER PRIMARY KEY CHECK(id=1), schema_version INTEGER NOT NULL CHECK(schema_version=2), revision INTEGER NOT NULL CHECK(revision>=0), payload TEXT NOT NULL); CREATE TABLE recovery (id INTEGER PRIMARY KEY, schema_version INTEGER NOT NULL CHECK(schema_version=2), revision INTEGER NOT NULL, payload TEXT NOT NULL);")?;
            for (id, revision, payload) in rows {
                transaction.execute(
                    "INSERT INTO documents VALUES (?1,2,?2,?3)",
                    params![id, revision, payload],
                )?;
            }
            for (id, revision, payload) in recovery {
                transaction.execute(
                    "INSERT INTO recovery VALUES (?1,2,?2,?3)",
                    params![id, revision, payload],
                )?;
            }
            transaction.execute_batch(
                "DROP TABLE documents_v1; DROP TABLE recovery_v1; PRAGMA user_version=2;",
            )?;
            transaction.commit()?;
            version = 2;
        }
        if version == 2 {
            let transaction =
                connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            transaction.execute_batch(
                "CREATE TABLE game_attachments (id TEXT PRIMARY KEY, bytes BLOB NOT NULL);",
            )?;
            if let Some(payload) = transaction
                .query_row("SELECT payload FROM documents WHERE id=1", [], |row| {
                    row.get::<_, String>(0)
                })
                .optional()?
            {
                let payload = normalize_payload(&payload)?;
                let workspace: Workspace = serde_json::from_str(&payload)
                    .map_err(|e| stored(&format!("Ungültige gespeicherte Daten: {e}")))?;
                validate(&workspace).map_err(|e| stored(&e.message))?;
                let (metadata, attachments) = without_attachment_bytes(&workspace);
                let payload = to_payload(&metadata).map_err(|e| stored(&e.message))?;
                for attachment in attachments {
                    transaction.execute(
                        "INSERT INTO game_attachments (id, bytes) VALUES (?1, ?2)",
                        params![attachment.id, attachment.bytes],
                    )?;
                }
                transaction.execute(
                    "UPDATE documents SET payload=?1 WHERE id=1",
                    params![payload],
                )?;
            }
            transaction.execute_batch("PRAGMA user_version=3;")?;
            transaction.commit()?;
            version = 3;
        }
        if version == 3 {
            let transaction =
                connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            for table in ["documents", "recovery"] {
                let mut rows = Vec::new();
                {
                    let mut statement =
                        transaction.prepare(&format!("SELECT id, payload FROM {table}"))?;
                    for row in statement.query_map([], |row| {
                        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                    })? {
                        let (id, payload) = row?;
                        let payload = normalize_payload(&payload)?;
                        let workspace: Workspace = serde_json::from_str(&payload)
                            .map_err(|e| stored(&format!("Ungültige gespeicherte Daten: {e}")))?;
                        validate(&workspace).map_err(|e| stored(&e.message))?;
                        rows.push((id, to_payload(&workspace).map_err(|e| stored(&e.message))?));
                    }
                }
                for (id, payload) in rows {
                    transaction.execute(
                        &format!("UPDATE {table} SET payload=?1 WHERE id=?2"),
                        params![payload, id],
                    )?;
                }
            }
            transaction.execute_batch("PRAGMA user_version=4;")?;
            transaction.commit()?;
            version = 4;
        }

        if version == 4 {
            let transaction =
                connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            for table in ["documents", "recovery"] {
                let mut rows = Vec::new();
                {
                    let mut statement =
                        transaction.prepare(&format!("SELECT id, payload FROM {table}"))?;
                    for row in statement.query_map([], |row| {
                        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                    })? {
                        let (id, payload) = row?;
                        let payload = normalize_payload(&payload)?;
                        let workspace: Workspace = serde_json::from_str(&payload)
                            .map_err(|e| stored(&format!("Ungültige gespeicherte Daten: {e}")))?;
                        validate(&workspace).map_err(|e| stored(&e.message))?;
                        rows.push((id, to_payload(&workspace).map_err(|e| stored(&e.message))?));
                    }
                }
                for (id, payload) in rows {
                    transaction.execute(
                        &format!("UPDATE {table} SET payload=?1 WHERE id=?2"),
                        params![payload, id],
                    )?;
                }
            }
            transaction.execute_batch("PRAGMA user_version=5;")?;
            transaction.commit()?;
            version = 5;
        }
        if version == 5 {
            let transaction =
                connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            transaction.execute_batch(
                "CREATE TABLE app_preferences (id INTEGER PRIMARY KEY CHECK(id=1), welcome_modal_version INTEGER NOT NULL CHECK(typeof(welcome_modal_version)='integer' AND welcome_modal_version BETWEEN 1 AND 4294967295)); PRAGMA user_version=6;",
            )?;
            transaction.commit()?;
            version = 6;
        }
        if version == 6 {
            let transaction =
                connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            transaction.execute_batch(
                "ALTER TABLE recovery ADD COLUMN detached_attachments INTEGER NOT NULL DEFAULT 0 CHECK(detached_attachments IN (0, 1));
                 CREATE TABLE recovery_attachments (
                    recovery_id INTEGER NOT NULL REFERENCES recovery(id) ON DELETE CASCADE,
                    attachment_id TEXT NOT NULL,
                    bytes BLOB NOT NULL,
                    PRIMARY KEY (recovery_id, attachment_id)
                 );
                 PRAGMA user_version=7;",
            )?;
            transaction.commit()?;
            version = 7;
        }
        if version == 7 {
            let transaction =
                connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            // Another process may have completed the upgrade while this connection waited.
            version = transaction.query_row("PRAGMA user_version", [], |row| row.get(0))?;
            if version == 7 {
                individual_training::migrate(&transaction)?;
                transaction.execute_batch("PRAGMA user_version=8;")?;
                version = 8;
            }
            transaction.commit()?;
        }
        if version == 8 {
            let transaction =
                connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            version = transaction.query_row("PRAGMA user_version", [], |row| row.get(0))?;
            if version == 8 {
                transaction.execute_batch(
                    "CREATE TABLE general_preferences (
                        id INTEGER PRIMARY KEY CHECK(id=1),
                        use_goals INTEGER NOT NULL CHECK(typeof(use_goals)='integer' AND use_goals IN (0, 1))
                     );
                     PRAGMA user_version=9;",
                )?;
                version = 9;
            }
            transaction.commit()?;
        }
        if (9..=SQLITE_SCHEMA_VERSION).contains(&version) {
            let transaction =
                connection.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            version = transaction.query_row("PRAGMA user_version", [], |row| row.get(0))?;
            if version == 9 {
                session_types::migrate_v10(&transaction)?;
                version = 10;
            }
            if version == 10 {
                session_types::migrate_v11(&transaction)?;
                content_categories::create_table(&transaction)?;
                if let Some(document) = document(&transaction)? {
                    let plans = individual_training::load(&transaction)?;
                    let snapshot = from_document_with_catalog(document, Some(plans), false)?;
                    let catalog = session_types::load(&transaction, false)?;
                    content_categories::replace_changed(
                        &transaction,
                        &snapshot.workspace,
                        legacy_type_refs(&catalog),
                    )?;
                }
                transaction.pragma_update(None, "user_version", 11)?;
                version = 11;
            }
            if version == 11 {
                migrate_training_areas(&transaction)?;
                transaction.pragma_update(None, "user_version", SQLITE_SCHEMA_VERSION)?;
                version = SQLITE_SCHEMA_VERSION;
            } else if version == SQLITE_SCHEMA_VERSION {
                training_areas::seed_if_empty(&transaction)?;
            }
            transaction.commit()?;
        }
        if version != SQLITE_SCHEMA_VERSION {
            return Err(stored(
                "Diese Entwicklungsversion unterstützt nur eine neu angelegte Datenbank. Bitte Backup wiederherstellen.",
            ));
        }
        Ok(Self { connection })
    }
    pub fn load_use_goals(&self) -> Result<bool> {
        let value = self
            .connection
            .query_row(
                "SELECT use_goals FROM general_preferences WHERE id=1",
                [],
                |row| row.get::<_, rusqlite::types::Value>(0),
            )
            .optional()?;
        match value {
            None | Some(rusqlite::types::Value::Integer(1)) => Ok(true),
            Some(rusqlite::types::Value::Integer(0)) => Ok(false),
            _ => Err(stored("Ungültige gespeicherte Einstellung für Ziele.")),
        }
    }
    pub fn save_use_goals(&mut self, use_goals: bool) -> Result<()> {
        self.connection.execute(
            "INSERT INTO general_preferences (id, use_goals) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET use_goals=excluded.use_goals",
            [use_goals],
        )?;
        Ok(())
    }
    pub fn load_welcome_modal_version(&self) -> Result<Option<u32>> {
        read_welcome_modal_version(&self.connection)
    }
    pub fn acknowledge_welcome_modal(&mut self, version: u32) -> Result<u32> {
        require(version > 0, "Ungültige Version des Willkommensdialogs.")?;
        let transaction = self
            .connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let version = read_welcome_modal_version(&transaction)?
            .map_or(version, |previous| previous.max(version));
        transaction.execute(
            "INSERT INTO app_preferences (id, welcome_modal_version) VALUES (1, ?1) ON CONFLICT(id) DO UPDATE SET welcome_modal_version=excluded.welcome_modal_version",
            params![version],
        )?;
        transaction.commit()?;
        Ok(version)
    }
    pub fn load(&self) -> Result<Snapshot> {
        let transaction = self.connection.unchecked_transaction()?;
        let snapshot = load_snapshot(&transaction)?;
        transaction.commit()?;
        Ok(snapshot)
    }
    pub fn save(&mut self, input: SaveInput) -> Result<Snapshot> {
        self.write(input, false)
    }
    fn write(&mut self, input: SaveInput, recovery: bool) -> Result<Snapshot> {
        let SaveInput {
            expected_revision,
            workspace,
            attachments,
        } = input;
        let (workspace, mut attachment_bytes) = without_attachment_bytes(&workspace);
        attachment_bytes.extend(attachments);
        let index = attachment_index(&workspace);
        let mut pending = HashMap::new();
        for attachment in attachment_bytes {
            require(
                index.contains_key(attachment.id.as_str()),
                "Ungültiger PDF-Anhang.",
            )?;
            match pending.entry(attachment.id) {
                std::collections::hash_map::Entry::Vacant(entry) => {
                    entry.insert(attachment.bytes);
                }
                std::collections::hash_map::Entry::Occupied(entry) => require(
                    entry.get() == &attachment.bytes,
                    "Widersprüchliche PDF-Daten.",
                )?,
            }
        }
        self.write_with_attachments(workspace, expected_revision, recovery, false, |_, id| {
            Ok(pending.remove(id))
        })
    }

    pub(crate) fn restore_detached(
        &mut self,
        workspace: Workspace,
        expected_revision: u64,
        mut read: impl FnMut(&str) -> Result<Vec<u8>>,
    ) -> Result<Snapshot> {
        self.write_with_attachments(workspace, expected_revision, true, true, |_, id| {
            read(id).map(Some)
        })
    }

    fn write_with_attachments(
        &mut self,
        mut workspace: Workspace,
        expected_revision: u64,
        recovery: bool,
        require_all: bool,
        mut read: impl FnMut(&Connection, &str) -> Result<Option<Vec<u8>>>,
    ) -> Result<Snapshot> {
        normalize_unit_types_for_write(&mut workspace)?;
        let payload = to_live_payload(&mut workspace)?;
        let mut attachment_index = attachment_index(&workspace);
        let transaction = self
            .connection
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let previous = document(&transaction)?;
        let current = u64::try_from(previous.as_ref().map_or(0, |document| document.revision))
            .map_err(|_| stored("Ungültige gespeicherte Revision."))?;
        if current != expected_revision {
            return Err(AppError { code: ErrorCode::Conflict, message: "Der gespeicherte Stand wurde geändert. Bitte den aktuellen Stand laden, bevor Änderungen übernommen werden.".into() });
        }
        let revision = current
            .checked_add(1)
            .filter(|r| *r <= 9_007_199_254_740_991)
            .ok_or_else(|| stored("Ungültige Datenversion."))?;
        let previous_plans = individual_training::load(&transaction)?;
        if recovery && let Some(previous) = previous {
            let old_revision = previous.revision;
            let colors = session_types::colors(&session_types::load(&transaction, true)?)?;
            let area_colors: training_areas::Colors = training_areas::load_areas(&transaction)?
                .into_iter()
                .map(|area| (area.id, area.color))
                .collect();
            let old_payload = if previous_plans.is_empty() {
                // Keep the original payload recoverable even if restoring over a damaged document.
                let colors = serde_json::to_string(&colors).map_err(|e| stored(&e.to_string()))?;
                transaction.query_row(
                    "SELECT json_set(?1, '$.sessionTypeColors', json(?2), '$.trainingAreaColors', json(?3))",
                    params![previous.payload, colors, serde_json::to_string(&area_colors).map_err(|e| stored(&e.to_string()))?],
                    |row| row.get::<_, String>(0),
                )?
            } else {
                let mut snapshot = from_document(previous, Some(previous_plans.clone()))?;
                snapshot.workspace.session_type_colors = colors;
                snapshot.workspace.training_area_colors = area_colors;
                to_payload(&snapshot.workspace)?
            };
            transaction.execute(
                "INSERT INTO recovery (schema_version, revision, payload, detached_attachments) VALUES (2, ?1, ?2, 1)",
                params![old_revision, old_payload],
            )?;
            transaction.execute(
                "INSERT INTO recovery_attachments (recovery_id, attachment_id, bytes)
                 SELECT ?1, id, bytes FROM game_attachments",
                [transaction.last_insert_rowid()],
            )?;
        }
        for (id, (filename, is_content)) in &attachment_index {
            let Some(bytes) = read(&transaction, id)? else {
                require(!require_all, "PDF-Anhang fehlt im Backup.")?;
                continue;
            };
            if *is_content {
                validate_content_pdf(filename, &bytes)?;
            } else {
                crate::games::validate_attachment(filename, &bytes)?;
            }
            transaction.execute(
                "INSERT INTO game_attachments (id, bytes) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET bytes=excluded.bytes",
                params![id, bytes],
            )?;
        }
        // SQLite reads only the id and length metadata, even for large BLOBs.
        let existing = {
            let mut statement =
                transaction.prepare("SELECT id, length(bytes) FROM game_attachments")?;
            statement
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?
        };
        for (id, size) in existing {
            match attachment_index.remove(id.as_str()) {
                Some((_, true)) => require(
                    size <= CONTENT_PDF_LIMIT as i64,
                    "Anlagen dürfen höchstens 1 MB groß sein.",
                )?,
                Some((_, false)) => {}
                None => {
                    transaction.execute("DELETE FROM game_attachments WHERE id=?1", [id])?;
                }
            }
        }
        require(
            attachment_index.is_empty(),
            "PDF-Anhang fehlt im lokalen Speicher.",
        )?;
        individual_training::replace_changed(&transaction, &previous_plans, &workspace)?;
        session_types::save_colors(&transaction, &workspace.session_type_colors, true)?;
        training_areas::save_colors(&transaction, &workspace.training_area_colors)?;
        let session_types = session_types::load(&transaction, true)?;
        let training_areas = training_areas::load_areas(&transaction)?;
        let unit_types = training_areas::load_types(&transaction)?;
        transaction.execute("INSERT INTO documents (id, schema_version, revision, payload) VALUES (1, 2, ?1, ?2) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, payload=excluded.payload", params![revision as i64, payload])?;
        content_categories::replace_changed(&transaction, &workspace, type_refs(&unit_types))?;
        transaction.commit()?;
        Ok(Snapshot {
            revision,
            workspace,
            session_types,
            training_areas,
            unit_types,
        })
    }
    pub(crate) fn export_backup(&mut self, path: &Path) -> Result<()> {
        let transaction = self.connection.transaction()?;
        let workspace = load_snapshot(&transaction)?.workspace;
        let mut attachment =
            transaction.prepare("SELECT bytes FROM game_attachments WHERE id=?1")?;
        crate::backup::write_zip(path, workspace, |id| {
            attachment
                .query_row([id], |row| row.get(0))
                .map_err(Into::into)
        })
    }

    #[cfg(test)]
    pub fn backup(&self) -> Result<String> {
        let mut workspace = self.load()?.workspace;
        hydrate_attachments(&self.connection, &mut workspace)?;
        serde_json::to_string_pretty(&Backup {
            format_version: 2,
            workspace,
        })
        .map_err(|e| stored(&e.to_string()))
    }
    pub fn recover(&mut self, expected_revision: u64) -> Result<Snapshot> {
        let previous: Option<(i64, String, bool)> = self
            .connection
            .query_row(
                "SELECT id, payload, detached_attachments FROM recovery ORDER BY id DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let (id, payload, detached) = previous
            .ok_or_else(|| invalid("Es gibt noch keinen Stand vor einer Wiederherstellung."))?;
        let snapshot = from_document(
            StoredDocument {
                schema_version: 2,
                revision: 0,
                payload,
            },
            None,
        )?;
        if detached {
            return self.write_with_attachments(snapshot.workspace, expected_revision, true, true, |connection, attachment_id| {
                Ok(connection.query_row(
                    "SELECT bytes FROM recovery_attachments WHERE recovery_id=?1 AND attachment_id=?2",
                    params![id, attachment_id],
                    |row| row.get(0),
                ).optional()?)
            });
        }
        validate_portable_content_attachments(&snapshot.workspace)?;
        let (workspace, attachments) = without_attachment_bytes(&snapshot.workspace);
        self.write(
            SaveInput {
                expected_revision,
                workspace,
                attachments,
            },
            true,
        )
    }
    pub fn restore(&mut self, contents: &str, expected_revision: u64) -> Result<Snapshot> {
        require(
            contents.len() <= 200 * 1024 * 1024,
            "Backup ist größer als 200 MiB.",
        )?;
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Envelope {
            format_version: u32,
            workspace: serde_json::Value,
        }
        let envelope: Envelope = serde_json::from_str(contents)
            .map_err(|e| invalid(&format!("Ungültiges Backup: {e}")))?;
        let workspace = match envelope.format_version {
            1 => crate::legacy::convert(&envelope.workspace.to_string())?,
            2 => {
                let mut value = envelope.workspace;
                normalize_workspace_value(&mut value);
                serde_json::from_value(value)
                    .map_err(|e| invalid(&format!("Ungültiges Backup: {e}")))?
            }
            _ => return Err(invalid("Nicht unterstützte Backupversion.")),
        };
        validate_portable_content_attachments(&workspace)?;
        let (workspace, attachments) = without_attachment_bytes(&workspace);
        self.write(
            SaveInput {
                expected_revision,
                workspace,
                attachments,
            },
            true,
        )
    }
    pub fn attachment_bytes(&self, ids: &[String]) -> Result<Vec<AttachmentBytes>> {
        ids.iter()
            .map(|id| {
                self.connection
                    .query_row(
                        "SELECT bytes FROM game_attachments WHERE id=?1",
                        [id],
                        |row| {
                            Ok(AttachmentBytes {
                                id: id.clone(),
                                bytes: row.get(0)?,
                            })
                        },
                    )
                    .optional()?
                    .ok_or_else(|| invalid("PDF-Anhang fehlt im lokalen Speicher."))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const FIXTURE: &str = include_str!("../../fixtures/workspace-v2.json");
    #[test]
    fn goals_preference_defaults_to_enabled_on_v8_upgrade_and_persists_after_reopen() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("v8.sqlite3");
        let mut store = Store::open(&path).unwrap();
        store.acknowledge_welcome_modal(3).unwrap();
        save(&mut store, workspace(), 0).unwrap();
        store.restore(FIXTURE, 1).unwrap();
        let backup = store.backup().unwrap();
        store
            .connection
            .execute_batch(
                "DROP TABLE content_category_refs; DROP TABLE general_preferences; DROP TABLE session_types; DROP TABLE legacy_session_types; DROP TABLE training_areas; PRAGMA user_version=8;",
            )
            .unwrap();
        drop(store);

        let mut store = Store::open(&path).unwrap();
        assert!(store.load_use_goals().unwrap());
        store.save_use_goals(false).unwrap();
        assert_eq!(store.load_welcome_modal_version().unwrap(), Some(3));
        assert_eq!(store.load().unwrap().revision, 2);
        assert_eq!(store.backup().unwrap(), backup);
        drop(store);

        let mut store = Store::open(&path).unwrap();
        assert!(!store.load_use_goals().unwrap());
        store.recover(2).unwrap();
        store.restore(&backup, 3).unwrap();
        assert!(!store.load_use_goals().unwrap());
        store.save_use_goals(true).unwrap();
        drop(store);
        assert!(Store::open(&path).unwrap().load_use_goals().unwrap());
    }

    #[test]
    fn welcome_version_is_monotonic_and_persists_after_reopen() {
        let path = std::env::temp_dir().join(format!(
            "ankerzug-welcome-{}-{}.sqlite3",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        {
            let mut store = Store::open(&path).unwrap();
            assert_eq!(store.load_welcome_modal_version().unwrap(), None);
            assert!(matches!(
                store.acknowledge_welcome_modal(0).unwrap_err().code,
                ErrorCode::InvalidInput
            ));
            assert_eq!(store.load_welcome_modal_version().unwrap(), None);
            assert_eq!(store.acknowledge_welcome_modal(3).unwrap(), 3);
            assert_eq!(store.acknowledge_welcome_modal(1).unwrap(), 3);
            assert_eq!(store.acknowledge_welcome_modal(u32::MAX).unwrap(), u32::MAX);
            assert_eq!(store.load().unwrap().revision, 0);
        }
        let store = Store::open(&path).unwrap();
        assert_eq!(store.load_welcome_modal_version().unwrap(), Some(u32::MAX));
        drop(store);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn welcome_preferences_are_independent_of_backup_restore_and_recovery() {
        let mut store = store();
        store.acknowledge_welcome_modal(7).unwrap();
        for contents in [include_str!("../../fixtures/workspace-v1.json"), FIXTURE] {
            let revision = store.load().unwrap().revision;
            store.restore(contents, revision).unwrap();
            assert_eq!(store.load_welcome_modal_version().unwrap(), Some(7));
        }
        let backup = store.backup().unwrap();
        assert!(!backup.contains("welcomeModalVersion"));
        assert!(!backup.contains("welcome_modal_version"));
        store.recover(2).unwrap();
        assert_eq!(store.load_welcome_modal_version().unwrap(), Some(7));
        let mut fresh = self::store();
        fresh.restore(&backup, 0).unwrap();
        assert_eq!(fresh.load_welcome_modal_version().unwrap(), None);
    }

    #[test]
    fn invalid_welcome_storage_fails_explicitly_without_overwriting() {
        for invalid in ["0", "-1", "4294967296", "1.5", "'invalid'"] {
            let mut store = store();
            store
                .connection
                .execute_batch("PRAGMA ignore_check_constraints=ON")
                .unwrap();
            store
                .connection
                .execute_batch(&format!(
                    "INSERT INTO app_preferences VALUES (1, {invalid})"
                ))
                .unwrap();
            assert!(matches!(
                store.load_welcome_modal_version().unwrap_err().code,
                ErrorCode::InvalidStoredValue
            ));
            assert!(matches!(
                store.acknowledge_welcome_modal(1).unwrap_err().code,
                ErrorCode::InvalidStoredValue
            ));
        }
        let mut store = store();
        store.acknowledge_welcome_modal(2).unwrap();
        store.connection.execute_batch("CREATE TRIGGER fail_welcome BEFORE UPDATE ON app_preferences BEGIN SELECT RAISE(ABORT, 'injected preference failure'); END;").unwrap();
        assert!(matches!(
            store.acknowledge_welcome_modal(3).unwrap_err().code,
            ErrorCode::Storage
        ));
        assert_eq!(store.load_welcome_modal_version().unwrap(), Some(2));
        assert_eq!(store.load().unwrap().revision, 0);
    }

    #[test]
    fn welcome_schema_constraints_reject_invalid_versions() {
        let store = store();
        for invalid in ["0", "-1", "4294967296", "1.5", "'invalid'", "NULL"] {
            assert!(
                store
                    .connection
                    .execute_batch(&format!(
                        "INSERT INTO app_preferences VALUES (1, {invalid})"
                    ))
                    .is_err()
            );
        }
        assert!(
            store
                .connection
                .execute("INSERT INTO app_preferences VALUES (2, 1)", [])
                .is_err()
        );
    }

    #[test]
    fn all_older_schema_paths_preserve_live_and_recovery_with_fresh_preferences() {
        let games: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/games-package-v1.json")).unwrap();
        for version in 1..=7 {
            let path = std::env::temp_dir().join(format!(
                "ankerzug-upgrade-{version}-{}-{}.sqlite3",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            let connection = Connection::open(&path).unwrap();
            connection.execute_batch(&format!(
                "CREATE TABLE documents (id INTEGER PRIMARY KEY, schema_version INTEGER NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL); CREATE TABLE recovery (id INTEGER PRIMARY KEY, schema_version INTEGER NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL); PRAGMA user_version={version};"
            )).unwrap();
            if version >= 3 {
                connection
                    .execute_batch(
                        "CREATE TABLE game_attachments (id TEXT PRIMARY KEY, bytes BLOB NOT NULL);",
                    )
                    .unwrap();
            }
            if version >= 6 {
                connection.execute_batch("CREATE TABLE app_preferences (id INTEGER PRIMARY KEY, welcome_modal_version INTEGER NOT NULL); INSERT INTO app_preferences VALUES (1, 1);").unwrap();
            }
            if version == 7 {
                connection
                    .execute_batch(
                        "ALTER TABLE recovery ADD COLUMN detached_attachments INTEGER NOT NULL DEFAULT 0;
                         CREATE TABLE recovery_attachments (
                             recovery_id INTEGER NOT NULL,
                             attachment_id TEXT NOT NULL,
                             bytes BLOB NOT NULL,
                             PRIMARY KEY (recovery_id, attachment_id)
                         );",
                    )
                    .unwrap();
            }
            let fixture = if version == 1 {
                include_str!("../../fixtures/workspace-v1.json")
            } else {
                FIXTURE
            };
            let packet: serde_json::Value = serde_json::from_str(fixture).unwrap();
            let mut live = packet["workspace"].clone();
            // Keep a non-default trainer decision and the original fixture IDs/legacy profiles.
            live["cycles"][0]["sessions"][0]["manuallyModified"] = true.into();
            if version >= 2 {
                live["games"] = games["games"].clone();
            }
            let expected_live = if version == 1 {
                crate::legacy::convert(&live.to_string()).unwrap()
            } else {
                let mut expected = live.clone();
                normalize_workspace_value(&mut expected);
                serde_json::from_value::<Workspace>(expected).unwrap()
            };
            let mut expected_recovery = expected_live.clone();
            expected_recovery.cycles[0].name = "Retained recovery record".into();
            let mut recovery = live.clone();
            recovery["cycles"][0]["name"] = "Retained recovery record".into();
            if (2..=3).contains(&version) {
                // Representative historic fields retired by the v3-to-v4 normalization.
                for value in [&mut live, &mut recovery] {
                    value["cycles"][0]["materialChanges"] = serde_json::json!([{"id":"retired-equipment", "date":"2026-10-01", "description":"Old equipment"}]);
                    value["cycles"][0]["planning"]["materialLookbackDays"] = 7.into();
                    value["cycles"][0]["planning"]["phases"][0]["capabilities"]["materialWarning"] =
                        true.into();
                }
            }
            let (metadata, attachment_bytes) = without_attachment_bytes(&expected_live);
            if version >= 3 {
                for attachment in &attachment_bytes {
                    connection
                        .execute(
                            "INSERT INTO game_attachments VALUES (?1, ?2)",
                            params![attachment.id, attachment.bytes],
                        )
                        .unwrap();
                }
                // v3+ live documents have metadata; recovery remains a self-contained copy.
                live["games"] = serde_json::to_value(&metadata.games).unwrap();
            }
            let schema = if version == 1 { 1 } else { 2 };
            connection
                .execute(
                    "INSERT INTO documents VALUES (1, ?1, 8, ?2)",
                    params![schema, live.to_string()],
                )
                .unwrap();
            connection
                .execute(
                    "INSERT INTO recovery (id, schema_version, revision, payload) VALUES (19, ?1, 6, ?2)",
                    params![schema, recovery.to_string()],
                )
                .unwrap();
            drop(connection);
            {
                let mut store = Store::open(&path).unwrap();
                assert_eq!(
                    store
                        .connection
                        .query_row("PRAGMA user_version", [], |row| row.get::<_, u32>(0))
                        .unwrap(),
                    SQLITE_SCHEMA_VERSION
                );
                assert!(store.load_use_goals().unwrap());
                assert_eq!(
                    store.load_welcome_modal_version().unwrap(),
                    (version >= 6).then_some(1)
                );
                assert_eq!(store.load().unwrap().revision, 8);
                assert_eq!(
                    to_payload(&store.load().unwrap().workspace).unwrap(),
                    to_payload(&metadata).unwrap()
                );
                let backup: Backup = serde_json::from_str(&store.backup().unwrap()).unwrap();
                assert_eq!(
                    to_payload(&backup.workspace).unwrap(),
                    to_payload(&expected_live).unwrap()
                );
                let (revision, payload): (i64, String) = store
                    .connection
                    .query_row(
                        "SELECT revision, payload FROM recovery WHERE id=19",
                        [],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .unwrap();
                assert_eq!(revision, 6);
                let stored_recovery = from_document(
                    StoredDocument {
                        schema_version: 2,
                        revision,
                        payload: payload.clone(),
                    },
                    None,
                )
                .unwrap();
                assert_eq!(
                    to_payload(&stored_recovery.workspace).unwrap(),
                    to_payload(&expected_recovery).unwrap()
                );
                for table in ["documents", "recovery"] {
                    let payload: String = store
                        .connection
                        .query_row(&format!("SELECT payload FROM {table}"), [], |row| {
                            row.get(0)
                        })
                        .unwrap();
                    for retired in ["materialChanges", "materialLookbackDays", "materialWarning"] {
                        assert!(!payload.contains(retired));
                    }
                }
                for attachment in &attachment_bytes {
                    assert_eq!(
                        store
                            .attachment_bytes(std::slice::from_ref(&attachment.id))
                            .unwrap()[0]
                            .bytes,
                        attachment.bytes
                    );
                }
                store.acknowledge_welcome_modal(1).unwrap();
            }
            {
                let mut store = Store::open(&path).unwrap();
                assert_eq!(store.load_welcome_modal_version().unwrap(), Some(1));
                let backup: Backup = serde_json::from_str(&store.backup().unwrap()).unwrap();
                assert_eq!(
                    to_payload(&backup.workspace).unwrap(),
                    to_payload(&expected_live).unwrap()
                );
                store.recover(8).unwrap();
                let backup: Backup = serde_json::from_str(&store.backup().unwrap()).unwrap();
                assert_eq!(
                    to_payload(&backup.workspace).unwrap(),
                    to_payload(&expected_recovery).unwrap()
                );
                assert_eq!(store.load().unwrap().revision, 9);
                assert_eq!(store.load_welcome_modal_version().unwrap(), Some(1));
            }
            std::fs::remove_file(path).unwrap();
        }
    }

    #[test]
    fn failed_preference_migration_preserves_schema_and_documents() {
        // The transactional migration must not replace a conflicting existing table.
        let path = std::env::temp_dir().join(format!(
            "ankerzug-failed-welcome-{}-{}.sqlite3",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let connection = Connection::open(&path).unwrap();
        connection.execute_batch("PRAGMA user_version=5; CREATE TABLE app_preferences (sentinel TEXT); INSERT INTO app_preferences VALUES ('preserved'); CREATE TABLE documents (payload TEXT); INSERT INTO documents VALUES ('unchanged');").unwrap();
        drop(connection);
        assert!(Store::open(&path).is_err());
        let connection = Connection::open(&path).unwrap();
        assert_eq!(
            connection
                .query_row("PRAGMA user_version", [], |row| row.get::<_, u32>(0))
                .unwrap(),
            5
        );
        assert_eq!(
            connection
                .query_row("SELECT sentinel FROM app_preferences", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "preserved"
        );
        assert_eq!(
            connection
                .query_row("SELECT payload FROM documents", [], |row| row
                    .get::<_, String>(0))
                .unwrap(),
            "unchanged"
        );
        drop(connection);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn retired_game_kind_is_reset_to_both_forms_without_resetting_new_choices() {
        let packet: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/games-package-v1.json")).unwrap();
        for kind in ["single", "group"] {
            let mut value =
                serde_json::json!({"cycles":[], "templates":[], "games": packet["games"]});
            let game = value["games"][0].as_object_mut().unwrap();
            game.remove("single");
            game.remove("team");
            game.insert("kind".into(), kind.into());
            let snapshot = from_document(
                StoredDocument {
                    schema_version: 2,
                    revision: 1,
                    payload: value.to_string(),
                },
                None,
            )
            .unwrap();
            assert!(snapshot.workspace.games[0].single);
            assert!(snapshot.workspace.games[0].team);
            let serialized = serde_json::to_value(&snapshot.workspace).unwrap();
            assert!(serialized["games"][0].get("kind").is_none());
            let mut store = Store::from_connection(Connection::open_in_memory().unwrap()).unwrap();
            let backup = serde_json::json!({"formatVersion":2, "workspace":value});
            store.restore(&backup.to_string(), 0).unwrap();
            assert!(store.load().unwrap().workspace.games[0].single);
            assert!(store.load().unwrap().workspace.games[0].team);
        }
        let mut value = serde_json::json!({"cycles":[], "templates":[], "games": packet["games"]});
        value["games"][0]["single"] = false.into();
        normalize_workspace_value(&mut value);
        assert_eq!(value["games"][0]["single"], false);
    }
    fn workspace() -> Workspace {
        let mut value: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
        normalize_workspace_value(&mut value["workspace"]);
        serde_json::from_value(value["workspace"].take()).unwrap()
    }

    fn with_area_colors(workspace: &mut serde_json::Value) {
        workspace["trainingAreaColors"] =
            serde_json::to_value(training_areas::default_colors()).unwrap();
    }
    fn store() -> Store {
        Store::from_connection(Connection::open_in_memory().unwrap()).unwrap()
    }
    fn save(store: &mut Store, workspace: Workspace, revision: u64) -> Result<Snapshot> {
        store.save(SaveInput {
            expected_revision: revision,
            workspace,
            attachments: vec![],
        })
    }

    #[test]
    fn individual_training_crud_reorders_and_moves_tasks_across_cycles() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("individual.sqlite3");
        let mut store = Store::open(&path).unwrap();
        let mut data = workspace();
        data.cycles[0].individual_plans = individual_training::fixture_plans();
        let mut next = data.cycles[0].clone();
        next.id = "individual-next-cycle".into();
        next.main_competition_id = "individual-next-competition".into();
        next.competitions.truncate(1);
        next.competitions[0].id = next.main_competition_id.clone();
        next.competitions[0].priority = Priority::A;
        next.weeks.clear();
        next.goals.clear();
        next.mesocycles.clear();
        next.periods.clear();
        next.slots.clear();
        next.sessions.clear();
        next.exclusions.clear();
        next.individual_plans[0].id = "individual-destination-archer".into();
        next.individual_plans[0].tasks.clear();
        data.cycles.push(next);
        let created = save(&mut store, data, 0).unwrap();
        let mut updated = created.workspace;
        updated.cycles[0].individual_plans[0].tasks.reverse();
        updated.cycles[0].individual_plans[0].tasks[0].description = "Lösen wiederholen".into();
        updated.cycles[0].individual_plans[0].tasks[0].arrow_count = Some(5000);
        save(&mut store, updated.clone(), 1).unwrap();
        drop(store);

        let mut store = Store::open(&path).unwrap();
        let persisted = store.load().unwrap();
        assert_eq!(persisted.revision, 2);
        assert_eq!(
            persisted.workspace.cycles[0].individual_plans,
            updated.cycles[0].individual_plans
        );
        assert!(
            !document(&store.connection)
                .unwrap()
                .unwrap()
                .payload
                .contains("individualPlans")
        );
        let mut moved = persisted.workspace;
        let task = moved.cycles[0].individual_plans[0].tasks.remove(0);
        moved.cycles[1].individual_plans[0].tasks.push(task.clone());
        assert!(matches!(
            save(&mut store, moved.clone(), 1).unwrap_err().code,
            ErrorCode::Conflict
        ));
        let saved = save(&mut store, moved, 2).unwrap();
        assert_eq!(
            store.load().unwrap().workspace.cycles[1].individual_plans[0].tasks,
            vec![task]
        );

        let mut deleted = saved.workspace;
        deleted.cycles[0].individual_plans.clear();
        deleted.cycles[1].individual_plans[0].tasks.clear();
        save(&mut store, deleted, 3).unwrap();
        assert!(
            store.load().unwrap().workspace.cycles[0]
                .individual_plans
                .is_empty()
        );
        let rows: i64 = store
            .connection
            .query_row(
                "SELECT count(*) FROM individual_training_tasks",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn existing_tasks_get_default_titles_and_can_be_renamed_without_schema_changes() {
        let mut store = store();
        let mut data = workspace();
        let mut plans = individual_training::fixture_plans();
        plans[0].tasks[0].title = DEFAULT_INDIVIDUAL_TRAINING_TASK_TITLE.into();
        data.cycles[0].individual_plans = plans.clone();
        save(&mut store, data, 0).unwrap();
        let schema = |store: &Store| -> (u32, String) {
            let version = store
                .connection
                .pragma_query_value(None, "user_version", |row| row.get(0))
                .unwrap();
            let sql = store
                .connection
                .query_row(
                    "SELECT sql FROM sqlite_schema WHERE name='individual_training_tasks'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            (version, sql)
        };
        let before = schema(&store);
        assert_eq!(before.0, SQLITE_SCHEMA_VERSION);
        assert!(
            !document(&store.connection)
                .unwrap()
                .unwrap()
                .payload
                .contains("individualTrainingTaskTitles")
        );
        let mut loaded = store.load().unwrap().workspace;
        assert_eq!(loaded.cycles[0].individual_plans, plans);
        let renamed = &mut loaded.cycles[0].individual_plans[0].tasks[0];
        renamed.title = "🏹".repeat(120);
        renamed.description.clear();
        save(&mut store, loaded.clone(), 1).unwrap();
        assert_eq!(schema(&store), before);
        assert_eq!(
            store.load().unwrap().workspace.cycles[0].individual_plans,
            loaded.cycles[0].individual_plans
        );
    }

    #[test]
    fn invalid_individual_training_input_and_rows_are_rejected() {
        let mut store = store();
        let mut data = workspace();
        data.cycles[0].individual_plans = individual_training::fixture_plans();
        data.cycles[0].individual_plans[0].bow_class = "🏹".repeat(120);
        save(&mut store, data.clone(), 0).unwrap();
        let baseline = serde_json::to_value(&data).unwrap();
        let invalid_fields = [
            (
                "/cycles/0/individualPlans/0/bowClass",
                "🏹".repeat(121).into(),
            ),
            (
                "/cycles/0/individualPlans/0/tasks/0/arrowCount",
                5001.into(),
            ),
            ("/cycles/0/individualPlans/0/tasks/0/title", " ".into()),
            (
                "/cycles/0/individualPlans/0/tasks/0/title",
                "🏹".repeat(121).into(),
            ),
            (
                "/cycles/0/individualPlans/0/tasks/0/startDate",
                "2026-02-29".into(),
            ),
            (
                "/cycles/0/individualPlans/0/tasks/0/endDate",
                "2026-07-01".into(),
            ),
        ];
        for (path, value) in invalid_fields {
            let mut input = baseline.clone();
            *input.pointer_mut(path).unwrap() = value;
            assert!(matches!(
                save(&mut store, serde_json::from_value(input).unwrap(), 1)
                    .unwrap_err()
                    .code,
                ErrorCode::InvalidInput
            ));
        }
        let mut duplicate_name = data.cycles[0].individual_plans[0].clone();
        duplicate_name.id = "individual-second-archer".into();
        duplicate_name.name = " Jörg\u{FEFF}".into();
        duplicate_name.tasks.clear();
        data.cycles[0].individual_plans.push(duplicate_name);
        assert!(save(&mut store, data, 1).is_err());
        assert_eq!(store.load().unwrap().revision, 1);

        store.connection.execute(
            "UPDATE individual_training_tasks SET status='unknown' WHERE id='individual-task-a'",
            [],
        ).unwrap();
        assert!(matches!(
            store.load().unwrap_err().code,
            ErrorCode::InvalidStoredValue
        ));
    }

    #[test]
    fn failed_individual_training_restore_rolls_back_tables_and_recovery() {
        let mut store = store();
        let mut data = workspace();
        let plans = individual_training::fixture_plans();
        data.cycles[0].individual_plans = plans.clone();
        save(&mut store, data, 0).unwrap();
        store
            .connection
            .execute_batch(
                "CREATE TRIGGER fail_write BEFORE UPDATE ON documents
             BEGIN SELECT RAISE(ABORT, 'simulated disk failure'); END;",
            )
            .unwrap();
        assert!(store.restore(FIXTURE, 1).is_err());
        let current = store.load().unwrap();
        assert_eq!(current.revision, 1);
        assert_eq!(current.workspace.cycles[0].individual_plans, plans);
        assert!(store.recover(1).is_err());
    }

    #[test]
    fn individual_training_migration_leaves_v7_unchanged_on_failure() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("v7.sqlite3");
        let mut store = Store::open(&path).unwrap();
        save(&mut store, workspace(), 0).unwrap();
        store.restore(FIXTURE, 1).unwrap();
        store
            .connection
            .execute_batch(
                "DROP TABLE individual_training_tasks;
                 DROP TABLE individual_training_plans;
                 CREATE TABLE individual_training_tasks (sentinel TEXT);
                 INSERT INTO individual_training_tasks VALUES ('keep');
                 PRAGMA user_version=7;",
            )
            .unwrap();
        drop(store);

        assert!(Store::open(&path).is_err());
        let connection = Connection::open(path).unwrap();
        let (version, revision, recovery_count, plan_table_count, sentinel): (i64, i64, i64, i64, String) =
            connection
                .query_row(
                    "SELECT (SELECT user_version FROM pragma_user_version),
                            (SELECT revision FROM documents WHERE id=1),
                            (SELECT count(*) FROM recovery),
                            (SELECT count(*) FROM sqlite_schema WHERE name='individual_training_plans'),
                            (SELECT sentinel FROM individual_training_tasks)",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
                )
                .unwrap();
        assert_eq!(
            (version, revision, recovery_count, plan_table_count),
            (7, 2, 1, 0)
        );
        assert_eq!(sentinel, "keep");
    }
    #[test]
    fn content_pdf_survives_restart_shared_references_backup_and_recovery() {
        let fixture: Backup =
            serde_json::from_str(include_str!("../../fixtures/workspace-regeneration.json"))
                .unwrap();
        let mut data = fixture.workspace;
        let bytes = b"%PDF-1.7\n%%EOF".to_vec();
        let id = "content-pdf".to_owned();
        let attachment = GameAttachment {
            id: id.clone(),
            filename: "Übung.pdf".into(),
            bytes: None,
        };
        data.templates[0].contents[0].attachment = Some(attachment.clone());
        let session = &mut data.cycles[0].sessions[0];
        session.contents[0].attachment = Some(attachment.clone());
        session.generation_baseline.as_mut().unwrap().contents[0].attachment = Some(attachment);

        let path = std::env::temp_dir().join(format!(
            "ankerzug-content-pdf-{}.sqlite",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let mut store = Store::open(&path).unwrap();
        let saved = store
            .save(SaveInput {
                expected_revision: 0,
                workspace: data,
                attachments: vec![AttachmentBytes {
                    id: id.clone(),
                    bytes: bytes.clone(),
                }],
            })
            .unwrap();
        assert!(attachments_mut(&mut saved.workspace.clone()).all(|a| a.bytes.is_none()));
        drop(store);
        let mut store = Store::open(&path).unwrap();
        let mut data = store.load().unwrap().workspace;
        assert!(attachments_mut(&mut data).all(|a| a.bytes.is_none()));
        let backup = store.backup().unwrap();
        let mut portable: Backup = serde_json::from_str(&backup).unwrap();
        let pdfs: Vec<_> = attachments_mut(&mut portable.workspace).collect();
        assert_eq!(pdfs.len(), 3);
        assert!(pdfs.iter().all(|a| a.bytes.as_ref() == Some(&bytes)));
        data.templates[0].contents[0].attachment = None;
        data.cycles[0].sessions[0].contents[0].attachment = None;
        save(&mut store, data.clone(), 1).unwrap();
        assert_eq!(
            store.attachment_bytes(std::slice::from_ref(&id)).unwrap()[0].bytes,
            bytes
        );
        data.cycles[0].sessions[0]
            .generation_baseline
            .as_mut()
            .unwrap()
            .contents[0]
            .attachment = None;
        save(&mut store, data, 2).unwrap();
        assert!(store.attachment_bytes(std::slice::from_ref(&id)).is_err());
        store.restore(&backup, 3).unwrap();
        assert_eq!(store.backup().unwrap(), backup);
        store.restore(FIXTURE, 4).unwrap();
        assert!(store.attachment_bytes(std::slice::from_ref(&id)).is_err());
        store.recover(5).unwrap();
        assert_eq!(store.backup().unwrap(), backup);
        drop(store);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn invalid_replacement_or_incomplete_portable_pdf_preserves_saved_state() {
        let mut store = store();
        let mut data = workspace();
        let bytes = b"%PDF-1.7\n%%EOF".to_vec();
        data.templates[0].contents[0].attachment = Some(GameAttachment {
            id: "original".into(),
            filename: "Aufgabe.pdf".into(),
            bytes: Some(bytes.clone()),
        });
        let saved = save(&mut store, data, 0).unwrap();
        let backup = store.backup().unwrap();
        let mut replacement = saved.workspace.clone();
        replacement.templates[0].contents[0]
            .attachment
            .as_mut()
            .unwrap()
            .id = "missing".into();
        assert!(save(&mut store, replacement, 1).is_err());
        let mut oversized = bytes.clone();
        oversized.resize(CONTENT_PDF_LIMIT + 1, b' ');
        assert!(
            store
                .save(SaveInput {
                    workspace: saved.workspace.clone(),
                    expected_revision: 1,
                    attachments: vec![AttachmentBytes {
                        id: "original".into(),
                        bytes: oversized
                    }]
                })
                .is_err()
        );
        let incomplete = Backup {
            format_version: 2,
            workspace: saved.workspace,
        };
        assert!(
            store
                .restore(&serde_json::to_string(&incomplete).unwrap(), 1)
                .is_err()
        );
        assert_eq!(store.load().unwrap().revision, 1);
        assert_eq!(store.backup().unwrap(), backup);
    }

    #[test]
    fn mesocycle_defaults_round_trip_and_dangling_references_roll_back() {
        let mut data = serde_json::from_str::<serde_json::Value>(FIXTURE).unwrap();
        let template_id = data["workspace"]["templates"][0]["id"].clone();
        data["workspace"]["cycles"][0]["mesocycles"][0]["defaultTemplateId"] = template_id.clone();
        let mut store = store();
        let saved = store.restore(&data.to_string(), 0).unwrap();
        assert_eq!(
            saved.workspace.cycles[0].mesocycles[0]
                .default_template_id
                .as_deref(),
            template_id.as_str()
        );
        let backup = store.backup().unwrap();
        store.restore(&backup, 1).unwrap();
        assert_eq!(store.backup().unwrap(), backup);
        let mut invalid = store.load().unwrap().workspace;
        invalid.cycles[0].mesocycles[0].default_template_id = Some("missing".into());
        assert!(save(&mut store, invalid, 2).is_err());
        assert_eq!(store.load().unwrap().revision, 2);
        assert_eq!(store.backup().unwrap(), backup);
        data["workspace"]["cycles"][0]["mesocycles"][0]
            .as_object_mut()
            .unwrap()
            .remove("defaultTemplateId");
        let old = store.restore(&data.to_string(), 2).unwrap();
        assert!(
            old.workspace.cycles[0].mesocycles[0]
                .default_template_id
                .is_none()
        );
    }

    #[test]
    fn mesocycle_training_targets_round_trip_and_invalid_targets_roll_back() {
        let mut store = store();
        let legacy = store.restore(FIXTURE, 0).unwrap();
        assert!(
            legacy.workspace.cycles[0].mesocycles[0]
                .training_area_targets
                .is_empty()
        );
        let mut workspace = legacy.workspace;
        let areas = &legacy.training_areas;
        let targets = vec![
            TrainingAreaTarget {
                training_area_id: areas[0].id.clone(),
                percent: 60.01,
            },
            TrainingAreaTarget {
                training_area_id: areas[1].id.clone(),
                percent: 39.99,
            },
        ];
        workspace.cycles[0].mesocycles[0].training_area_targets = targets.clone();
        save(&mut store, workspace, 1).unwrap();
        let backup = store.backup().unwrap();
        let restored = store.restore(&backup, 2).unwrap();
        assert_eq!(
            restored.workspace.cycles[0].mesocycles[0].training_area_targets,
            targets
        );

        for invalid_target in [
            TrainingAreaTarget {
                percent: 40.0,
                ..targets[1].clone()
            },
            TrainingAreaTarget {
                percent: 39.991,
                ..targets[1].clone()
            },
            TrainingAreaTarget {
                percent: -1.0,
                ..targets[1].clone()
            },
            TrainingAreaTarget {
                training_area_id: "missing".into(),
                ..targets[1].clone()
            },
            targets[0].clone(),
        ] {
            let mut workspace = restored.workspace.clone();
            workspace.cycles[0].mesocycles[0].training_area_targets[1] = invalid_target;
            assert!(save(&mut store, workspace, 3).is_err());
        }
        assert_eq!(store.load().unwrap().revision, 3);
        assert_eq!(store.backup().unwrap(), backup);
    }

    #[test]
    fn mesocycle_colors_persist_and_restore_with_compatible_defaults() {
        for color in ["grey", "lightGreen", "darkGreen", "blue", "orange", "red"] {
            let mut data = serde_json::from_str::<serde_json::Value>(FIXTURE).unwrap();
            data["workspace"]["cycles"][0]["mesocycles"][0]["color"] = color.into();
            let mut store = store();
            store.restore(&data.to_string(), 0).unwrap();
            let saved =
                serde_json::from_str::<serde_json::Value>(&store.backup().unwrap()).unwrap();
            assert_eq!(
                saved["workspace"]["cycles"][0]["mesocycles"][0]["color"],
                color
            );
            let backup = store.backup().unwrap();
            store.restore(&backup, 1).unwrap();
            assert_eq!(store.backup().unwrap(), backup);
        }
        let mut old = serde_json::from_str::<serde_json::Value>(FIXTURE).unwrap();
        for phase in old["workspace"]["cycles"][0]["mesocycles"]
            .as_array_mut()
            .unwrap()
        {
            phase.as_object_mut().unwrap().remove("color");
        }
        let mut store = store();
        let restored = store.restore(&old.to_string(), 0).unwrap();
        assert!(
            restored.workspace.cycles[0]
                .mesocycles
                .iter()
                .all(|m| m.color == MesoCycleColor::Grey)
        );
        for invalid_color in [serde_json::json!("purple"), serde_json::Value::Null] {
            old["workspace"]["cycles"][0]["mesocycles"][0]["color"] = invalid_color;
            assert!(store.restore(&old.to_string(), 1).is_err());
            assert_eq!(store.load().unwrap().revision, 1);
        }
    }

    #[test]
    fn v9_palette_moves_to_seeded_catalog_and_survives_backup_recovery_and_reopen() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("v9.sqlite3");
        let mut store = Store::open(&path).unwrap();
        let mut data = workspace();
        let bat = SessionType::try_from("BAT".to_owned()).unwrap();
        data.session_type_colors
            .insert(bat.clone(), "#123456".into());
        save(&mut store, data.clone(), 0).unwrap();
        store
            .connection
            .execute_batch("DROP TABLE content_category_refs; DROP TABLE session_types; DROP TABLE legacy_session_types; DROP TABLE training_areas; PRAGMA user_version=9;")
            .unwrap();
        store
            .connection
            .execute(
                "UPDATE documents SET payload = ?1 WHERE id = 1",
                [to_payload(&data).unwrap()],
            )
            .unwrap();
        drop(store);

        let mut store = Store::open(&path).unwrap();
        let snapshot = store.load().unwrap();
        assert_eq!(snapshot.revision, 1);
        assert_eq!(
            to_payload(&snapshot.workspace).unwrap(),
            to_payload(&data).unwrap()
        );
        assert!(
            !document(&store.connection)
                .unwrap()
                .unwrap()
                .payload
                .contains("sessionTypeColors")
        );
        let seed = &session_types::SEED[0];
        let first = &snapshot.session_types[0];
        assert_eq!(
            (&first.id, &first.code, first.color.as_str()),
            (&seed.id, &seed.code, "#123456")
        );

        store
            .connection
            .execute(
                "UPDATE legacy_session_types SET name = 'Lokaler Name' WHERE code = 'BAT'",
                [],
            )
            .unwrap();
        let original = store.backup().unwrap();
        let mut replacement: Backup = serde_json::from_str(&original).unwrap();
        replacement
            .workspace
            .session_type_colors
            .insert(bat.clone(), "#fedcba".into());
        store
            .restore(&serde_json::to_string(&replacement).unwrap(), 1)
            .unwrap();
        assert_eq!(
            store.load().unwrap().workspace.session_type_colors[&bat],
            "#fedcba"
        );
        store.recover(2).unwrap();
        drop(store);

        let store = Store::open(&path).unwrap();
        let snapshot = store.load().unwrap();
        assert_eq!(snapshot.session_types[0].id, seed.id);
        assert_eq!(snapshot.session_types[0].name, "Lokaler Name");
        assert_eq!(snapshot.workspace.session_type_colors[&bat], "#123456");
        assert_eq!(store.backup().unwrap(), original);
    }

    #[test]
    fn empty_catalog_is_seeded_with_the_same_ids_on_reopen() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("catalog.sqlite3");
        let store = Store::open(&path).unwrap();
        let original = serde_json::to_value(store.load().unwrap().session_types).unwrap();
        store
            .connection
            .execute("DELETE FROM session_types", [])
            .unwrap();
        drop(store);

        let store = Store::open(&path).unwrap();
        let reseeded = serde_json::to_value(store.load().unwrap().session_types).unwrap();
        assert_eq!(reseeded, original);
    }

    #[test]
    fn session_type_colors_default_for_old_data_and_reject_invalid_maps_atomically() {
        let mut old = serde_json::from_str::<serde_json::Value>(FIXTURE).unwrap();
        old["workspace"]
            .as_object_mut()
            .unwrap()
            .remove("sessionTypeColors");
        let mut store = store();
        let restored = store.restore(&old.to_string(), 0).unwrap();
        assert_eq!(
            restored.workspace.session_type_colors,
            default_session_type_colors()
        );
        let backup = store.backup().unwrap();
        store.restore(&backup, 1).unwrap();
        assert_eq!(store.backup().unwrap(), backup);

        for invalid in [
            serde_json::json!({"BAT": "#155fa0"}),
            serde_json::json!({
                "BAT": "#155fa0", "ET": "#2f80c3", "LK": "#c62828", "BAT-WE": "#5c6bc0",
                "ZPT": "#d04a76", "KNT": "#d98928", "KT": "#4f9c55", "AT": "#6aa84f",
                "MT": "#7b61a8", "M-T": "#777d84", "GT": "#7cb9e8", "KAT": "not-a-colour"
            }),
            serde_json::json!({"unknown": "#ffffff"}),
        ] {
            old["workspace"]["sessionTypeColors"] = invalid;
            assert!(store.restore(&old.to_string(), 2).is_err());
            assert_eq!(store.load().unwrap().revision, 2);
            assert_eq!(store.backup().unwrap(), backup);
        }
    }

    #[test]
    fn additional_session_types_survive_storage_and_backup_restore() {
        for session_type in ["KAT", "KT", "KNT"] {
            let mut backup = serde_json::from_str::<serde_json::Value>(FIXTURE).unwrap();
            backup["workspace"]["cycles"][0]["slots"][0]["sessionType"] = session_type.into();
            backup["workspace"]["cycles"][0]["sessions"][0]["sessionType"] = session_type.into();
            backup["workspace"]["templates"][0]["sessionType"] = session_type.into();
            let mut original = store();
            original.restore(&backup.to_string(), 0).unwrap();
            let workspace = serde_json::to_value(original.load().unwrap().workspace).unwrap();
            normalize_workspace_value(&mut backup["workspace"]);
            with_area_colors(&mut backup["workspace"]);
            assert_eq!(workspace, backup["workspace"]);
            let mut restored = store();
            restored.restore(&original.backup().unwrap(), 0).unwrap();
            assert_eq!(
                serde_json::to_value(restored.load().unwrap().workspace).unwrap(),
                workspace
            );
        }
    }

    #[test]
    fn block_material_defaults_for_old_backups_and_rejects_invalid_values() {
        let mut backup = serde_json::from_str::<serde_json::Value>(FIXTURE).unwrap();
        let block = &mut backup["workspace"]["cycles"][0]["sessions"][0]["contents"][0];
        block.as_object_mut().unwrap().remove("material");
        let mut original = store();
        let restored = original.restore(&backup.to_string(), 0).unwrap();
        assert_eq!(
            restored.workspace.cycles[0].sessions[0].contents[0].material,
            ""
        );
        for invalid_material in [serde_json::Value::Null, serde_json::json!(42)] {
            backup["workspace"]["cycles"][0]["sessions"][0]["contents"][0]["material"] =
                invalid_material;
            assert!(original.restore(&backup.to_string(), 1).is_err());
            assert_eq!(original.load().unwrap().revision, 1);
        }
    }

    #[test]
    fn block_goals_default_for_old_backups_and_reject_overlong_values() {
        let mut backup = serde_json::from_str::<serde_json::Value>(FIXTURE).unwrap();
        let block = &mut backup["workspace"]["cycles"][0]["sessions"][0]["contents"][0];
        block.as_object_mut().unwrap().remove("goals");
        let mut original = store();
        let restored = original.restore(&backup.to_string(), 0).unwrap();
        assert_eq!(
            restored.workspace.cycles[0].sessions[0].contents[0].goals,
            ""
        );
        backup["workspace"]["cycles"][0]["sessions"][0]["contents"][0]["goals"] =
            "a".repeat(301).into();
        assert!(original.restore(&backup.to_string(), 1).is_err());
        assert_eq!(original.load().unwrap().revision, 1);
    }

    #[test]
    fn block_notes_accept_400_unicode_characters_and_reject_401_without_mutating() {
        let mut backup = serde_json::from_str::<serde_json::Value>(FIXTURE).unwrap();
        let notes = "ä".repeat(400);
        backup["workspace"]["cycles"][0]["sessions"][0]["contents"][0]["notes"] =
            notes.clone().into();
        let mut original = store();
        let restored = original.restore(&backup.to_string(), 0).unwrap();
        assert_eq!(
            restored.workspace.cycles[0].sessions[0].contents[0].notes,
            notes
        );

        backup["workspace"]["cycles"][0]["sessions"][0]["contents"][0]["notes"] =
            "ä".repeat(401).into();
        assert!(original.restore(&backup.to_string(), 1).is_err());
        assert_eq!(original.load().unwrap().revision, 1);
        assert_eq!(
            original.load().unwrap().workspace.cycles[0].sessions[0].contents[0].notes,
            "ä".repeat(400)
        );
    }

    #[test]
    fn pause_blocks_survive_storage_backup_and_restore() {
        let mut data = workspace();
        data.cycles[0].sessions[0].contents[0].category = "Pause".into();
        data.cycles[0].sessions[0].contents[0].content = "Trinkpause".into();
        data.cycles[0].sessions[0].contents[0].areas.clear();
        data.templates[0].contents[0].category = "Pause".into();
        let mut original = store();
        save(&mut original, data, 0).unwrap();
        let mut restored = store();
        let snapshot = restored.restore(&original.backup().unwrap(), 0).unwrap();
        assert_eq!(
            snapshot.workspace.cycles[0].sessions[0].contents[0].category,
            "Pause"
        );
        assert_eq!(
            snapshot.workspace.templates[0].contents[0].category,
            "Pause"
        );
        assert_eq!(original.backup().unwrap(), restored.backup().unwrap());
    }

    fn return_to_v10(store: &Store) {
        store
            .connection
            .execute_batch(
                "DROP TABLE content_category_refs;
             DROP TABLE session_types;
             DROP TABLE training_areas;
             ALTER TABLE legacy_session_types RENAME TO session_types;
             DELETE FROM session_types WHERE scope = 'contentOnly';
             ALTER TABLE session_types DROP COLUMN scope;
             PRAGMA user_version=10;",
            )
            .unwrap();
    }

    #[test]
    fn v10_content_categories_get_foreign_keys_for_templates_sessions_and_baselines() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("v10.sqlite3");
        let store = Store::open(&path).unwrap();
        return_to_v10(&store);
        let fixture: Backup =
            serde_json::from_str(include_str!("../../fixtures/workspace-regeneration.json"))
                .unwrap();
        let mut data = fixture.workspace;
        data.templates[0].contents[0].category = "Alter Typ".into();
        let session = &mut data.cycles[0].sessions[0];
        let block = &mut session.contents[0];
        block.category = "Aufwärmen".into();
        let block_id = block.id.clone();
        let baseline = &mut session.generation_baseline.as_mut().unwrap().contents[0];
        baseline.id.clone_from(&block_id);
        baseline.category = "ET".into();
        let payload = to_live_payload(&mut data).unwrap();
        store.connection.execute(
            "INSERT INTO documents (id, schema_version, revision, payload) VALUES (1, 2, 4, ?1)",
            [&payload],
        ).unwrap();
        drop(store);

        let mut store = Store::open(&path).unwrap();
        let snapshot = store.load().unwrap();
        assert_eq!(snapshot.revision, 4);
        let lookup = |store: &Store, kind: &str, id: &str| -> Option<String> {
            store.connection.query_row(
                "SELECT fk_category FROM content_category_refs WHERE owner_kind = ?1 AND block_id = ?2",
                params![kind, id],
                |row| row.get(0),
            ).unwrap()
        };
        let category_id = |code: &str| -> Option<String> {
            snapshot
                .unit_types
                .iter()
                .find(|row| row.code == code)
                .map(|row| row.id.clone())
        };
        assert_eq!(
            lookup(&store, "session", &block_id),
            category_id("Aufwärmen/Einschießen")
        );
        assert_eq!(lookup(&store, "baseline", &block_id), category_id("ET"));
        assert_eq!(
            lookup(&store, "template", &data.templates[0].contents[0].id),
            None
        );
        assert_eq!(
            snapshot.workspace.templates[0].contents[0].category,
            "Alter Typ"
        );
        let migrated: serde_json::Value =
            serde_json::from_str(&document(&store.connection).unwrap().unwrap().payload).unwrap();
        assert_eq!(
            migrated["cycles"][0]["sessions"][0]["contents"][0]["category"],
            "Aufwärmen/Einschießen"
        );
        assert!(store.connection.execute(
            "UPDATE content_category_refs SET fk_category = '4a4b9d1c-8363-4651-9af0-2606b5b04079'
             WHERE owner_kind = 'session'",
            [],
        ).is_err());

        data.cycles[0].sessions[0].contents[0].category = "Pause".into();
        store
            .connection
            .execute_batch(
                "CREATE TRIGGER reject_category_change BEFORE UPDATE ON content_category_refs
             BEGIN SELECT RAISE(ABORT, 'simulated category write failure'); END;",
            )
            .unwrap();
        assert!(save(&mut store, data.clone(), 4).is_err());
        assert_eq!(store.load().unwrap().revision, 4);
        assert_eq!(
            lookup(&store, "session", &block_id),
            category_id("Aufwärmen/Einschießen")
        );

        store
            .connection
            .execute_batch("DROP TRIGGER reject_category_change;")
            .unwrap();
        save(&mut store, data, 4).unwrap();
        drop(store);
        let store = Store::open(&path).unwrap();
        assert_eq!(lookup(&store, "session", &block_id), category_id("Pause"));
        assert_eq!(lookup(&store, "baseline", &block_id), category_id("ET"));
    }

    #[test]
    fn v11_training_area_migration_preserves_blocks_tasks_and_manual_baselines() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("v11.sqlite3");
        let store = Store::open(&path).unwrap();
        return_to_v10(&store);

        let fixture: Backup =
            serde_json::from_str(include_str!("../../fixtures/workspace-regeneration.json"))
                .unwrap();
        let mut workspace = fixture.workspace;
        let session = &mut workspace.cycles[0].sessions[0];
        session.notes = "Manuell geplant".into();
        session.manually_modified = true;
        session.contents[0].category = "Aufwärmen".into();
        let mut second = session.contents[0].clone();
        second.id = "second-warm-up".into();
        second.category = "Einschießen".into();
        second.start_offset_minutes = 30;
        second.duration_minutes = 10;
        second.planned_arrow_count = Some(8);
        session.contents.push(second);
        session.generation_baseline.as_mut().unwrap().contents[0].category = "BAT-WE".into();
        workspace.templates[0].contents[0].category = "Kraft / spezifische Kraft".into();
        workspace.cycles[0].individual_plans = individual_training::fixture_plans();
        workspace.cycles[0].individual_plans[0].tasks[0].session_type =
            SessionType::try_from("KNT".to_owned()).unwrap();

        let mut connection = store.connection;
        let transaction = connection.transaction().unwrap();
        session_types::migrate_v11(&transaction).unwrap();
        content_categories::create_table(&transaction).unwrap();
        let payload = to_live_payload(&mut workspace).unwrap();
        transaction
            .execute("INSERT INTO documents VALUES (1, 2, 8, ?1)", [&payload])
            .unwrap();
        individual_training::replace_changed(&transaction, &HashMap::new(), &workspace).unwrap();
        let legacy = session_types::load(&transaction, false).unwrap();
        let mut expected = workspace.clone();
        // v11 resolved documented aliases while retaining their original text.
        expected.templates[0].contents[0].category = "KAT".into();
        content_categories::replace_changed(&transaction, &expected, legacy_type_refs(&legacy))
            .unwrap();
        transaction.pragma_update(None, "user_version", 11).unwrap();
        transaction.commit().unwrap();
        drop(connection);

        let mut store = Store::open(&path).unwrap();
        let snapshot = store.load().unwrap();
        assert_eq!(snapshot.revision, 8);
        assert_eq!(snapshot.training_areas.len(), 6);
        assert!(store.connection.execute(
            "UPDATE session_types SET training_area_id = 'ffffffff-ffff-4fff-8fff-ffffffffffff' WHERE code = 'ET'", [],
        ).is_err());
        expected.templates[0].contents[0].category = "SAT".into();
        expected.cycles[0].individual_plans[0].tasks[0].session_type =
            SessionType::try_from("SAT".to_owned()).unwrap();
        let session = &mut expected.cycles[0].sessions[0];
        for block in &mut session.contents {
            block.category = "Aufwärmen/Einschießen".into();
        }
        session.generation_baseline.as_mut().unwrap().contents[0].category = "WKT".into();
        assert_eq!(
            to_payload(&snapshot.workspace).unwrap(),
            to_payload(&expected).unwrap()
        );

        let mut edited = snapshot.workspace;
        let id = snapshot.training_areas[0].id.clone();
        edited
            .training_area_colors
            .insert(id.clone(), "invalid".into());
        assert!(save(&mut store, edited.clone(), 8).is_err());
        edited
            .training_area_colors
            .insert(id.clone(), "#123456".into());
        store.connection.execute_batch("CREATE TRIGGER fail_plan BEFORE UPDATE ON documents BEGIN SELECT RAISE(ABORT, 'write failed'); END;").unwrap();
        assert!(save(&mut store, edited.clone(), 8).is_err());
        assert_eq!(
            store.load().unwrap().workspace.training_area_colors,
            expected.training_area_colors
        );
        store
            .connection
            .execute("DROP TRIGGER fail_plan", [])
            .unwrap();
        save(&mut store, edited, 8).unwrap();
        drop(store);
        let mut reopened = Store::open(&path).unwrap();
        assert_eq!(
            reopened.load().unwrap().workspace.training_area_colors[&id],
            "#123456"
        );
        reopened.restore(FIXTURE, 9).unwrap();
        assert_eq!(
            reopened.recover(10).unwrap().workspace.training_area_colors[&id],
            "#123456"
        );
    }

    #[test]
    fn legacy_content_types_normalize_on_database_load_and_backup_restore() {
        let mut backup: serde_json::Value = serde_json::from_str(FIXTURE).unwrap();
        let template = &mut backup["workspace"]["templates"][0];
        let source = template["contents"][0].clone();
        let aliases = [
            ("Regeneration", "Pause"),
            ("Koordination", "SKT"),
            ("Mentaltraining", "SPT"),
            ("Material / Tuning", "M-T"),
            ("Technik", "ET"),
            ("Volumentraining", "SAT"),
            ("Kraft / spezifische Kraft", "SAT"),
            ("Scoring", "LK"),
            ("Wettkampfsimulation", "WKT"),
            ("Matchplay / Duelle", "WKT"),
            ("Blank Bale / Scheibe ohne Wertung", "BAT"),
            ("Spiel", "Spiel"),
            ("Aufwärmen", "Aufwärmen/Einschießen"),
            ("Einschießen", "Aufwärmen/Einschießen"),
            ("Cool-down", "Cool-down"),
            ("Pause", "Pause"),
            ("Sonstiges", "Sonstiges"),
            ("", ""),
            ("Alter Typ", "Alter Typ"),
        ];
        let blocks: Vec<_> = aliases
            .iter()
            .enumerate()
            .map(|(index, (legacy, _))| {
                let mut block = source.clone();
                block["id"] = format!("old-block-{index}").into();
                block["category"] = (*legacy).into();
                block["durationMinutes"] = (index + 1).into();
                block["content"] = format!("Anleitung {index}").into();
                block
            })
            .collect();
        template["contents"] = blocks.clone().into();
        let session = &mut backup["workspace"]["cycles"][0]["sessions"][0];
        session["sessionType"] = "ET".into();
        session["contents"][0]["category"] = "Regeneration".into();
        let store = store();
        return_to_v10(&store);
        store
            .connection
            .execute(
                "INSERT INTO documents (id, schema_version, revision, payload) VALUES (1, 2, 1, ?1)",
                [backup["workspace"].to_string()],
            )
            .unwrap();
        let mut store = Store::from_connection(store.connection).unwrap();
        let loaded = store.load().unwrap();
        let restored = store.restore(&backup.to_string(), 1).unwrap();
        let mut expected = backup["workspace"].clone();
        with_area_colors(&mut expected);
        expected["cycles"][0]["sessions"][0]["contents"][0]["category"] = "Pause".into();
        for (index, (_, canonical)) in aliases.into_iter().enumerate() {
            expected["templates"][0]["contents"][index]["category"] = canonical.into();
        }
        for snapshot in [loaded, restored, store.load().unwrap()] {
            assert_eq!(serde_json::to_value(snapshot.workspace).unwrap(), expected);
        }

        let mut old: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/workspace-v1.json")).unwrap();
        old["workspace"]["templates"][0]["contents"][0]["category"] = "Regeneration".into();
        let restored = store.restore(&old.to_string(), 2).unwrap();
        let block = &restored.workspace.templates[0].contents[0];
        assert_eq!(block.category, "Pause");
        assert_eq!(block.areas, vec![Area::REGENERATION]);
    }

    #[test]
    fn shared_contract_round_trip_is_exact() {
        for fixture in [
            FIXTURE,
            include_str!("../../fixtures/workspace-regeneration.json"),
        ] {
            let backup: Backup = serde_json::from_str(fixture).unwrap();
            validate(&backup.workspace).unwrap();
            let mut original: serde_json::Value = serde_json::from_str(fixture).unwrap();
            with_area_colors(&mut original["workspace"]);
            assert_eq!(serde_json::to_value(backup).unwrap(), original);
        }
    }
    #[test]
    fn generation_baselines_round_trip_reopen_and_restore_without_fabricating_history() {
        let mut data = serde_json::from_str::<serde_json::Value>(FIXTURE).unwrap();
        let session = &mut data["workspace"]["cycles"][0]["sessions"][0];
        let mut baseline = serde_json::Map::new();
        for key in [
            "date",
            "startTime",
            "plannedDuration",
            "name",
            "mesoCycleId",
            "sessionType",
            "reduced",
            "volume",
            "intensity",
            "competitionSpecificity",
            "contents",
        ] {
            baseline.insert(key.into(), session[key].clone());
        }
        // Former phase references are historical, and snapshot content IDs are not live entities.
        baseline.insert("mesoCycleId".into(), "former-phase".into());
        session["generationBaseline"] = baseline.into();
        let directory = tempfile::tempdir().unwrap();
        let database = directory.path().join("plan.db");
        let original;
        {
            let mut store = Store::open(&database).unwrap();
            store.restore(&data.to_string(), 0).unwrap();
            original = store.backup().unwrap();
            normalize_workspace_value(&mut data["workspace"]);
            with_area_colors(&mut data["workspace"]);
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&original).unwrap(),
                data
            );
        }
        {
            let mut store = Store::open(&database).unwrap();
            assert_eq!(store.backup().unwrap(), original);
            store.restore(FIXTURE, 1).unwrap();
            assert!(
                store.load().unwrap().workspace.cycles[0].sessions[0]
                    .generation_baseline
                    .is_none()
            );
            store.recover(2).unwrap();
            assert_eq!(store.backup().unwrap(), original);
            let revision = store.load().unwrap().revision;
            for (key, value) in [
                ("date", serde_json::json!("2026-02-30")),
                ("startTime", serde_json::json!("25:00")),
                ("volume", serde_json::json!(6)),
                ("plannedDuration", serde_json::json!(0)),
            ] {
                let mut invalid = data.clone();
                invalid["workspace"]["cycles"][0]["sessions"][0]["generationBaseline"][key] = value;
                assert!(store.restore(&invalid.to_string(), revision).is_err());
                assert_eq!(store.load().unwrap().revision, revision);
                assert_eq!(store.backup().unwrap(), original);
            }
            let mut stale = store.load().unwrap().workspace;
            stale.cycles[0].sessions[0].name = "Stale regeneration".into();
            assert!(matches!(
                save(&mut store, stale, revision - 1).unwrap_err().code,
                ErrorCode::Conflict
            ));
            assert_eq!(store.backup().unwrap(), original);
        }
    }
    #[test]
    fn renamed_arrow_count_keeps_optional_integer_bounds() {
        for value in [None, Some(0), Some(80), Some(100)] {
            let mut data = workspace();
            data.cycles[0].mesocycles[0].legacy_arrow_count = value;
            validate(&data).unwrap();
        }
        let mut data = workspace();
        data.cycles[0].mesocycles[0].legacy_arrow_count = Some(101);
        assert!(validate(&data).is_err());
        for value in ["-1", "0.5"] {
            assert!(
                serde_json::from_str::<Backup>(&FIXTURE.replace(
                    "\"legacyArrowCount\": 80",
                    &format!("\"arrowCount\": {value}")
                ))
                .is_err()
            );
        }
    }
    #[test]
    fn creation_update_and_owned_deletion_are_atomic() {
        let mut store = store();
        assert_eq!(store.load().unwrap().revision, 0);
        save(&mut store, workspace(), 0).unwrap();
        let mut state = store.load().unwrap();
        state.workspace.cycles[0].name = "Changed".into();
        state.workspace.cycles[0].sessions[0].name = "Technik und Scoring".into();
        state.workspace.cycles[0].mesocycles[0].legacy_arrow_count = Some(100);
        save(&mut store, state.workspace, 1).unwrap();
        let saved = store.load().unwrap();
        assert_eq!(saved.workspace.cycles[0].name, "Changed");
        assert_eq!(
            saved.workspace.cycles[0].sessions[0].name,
            "Technik und Scoring"
        );
        assert_eq!(
            saved.workspace.cycles[0].mesocycles[0].legacy_arrow_count,
            Some(100)
        );
        let mut state = store.load().unwrap();
        state.workspace.cycles.clear();
        save(&mut store, state.workspace, 2).unwrap();
        let state = store.load().unwrap();
        assert!(state.workspace.cycles.is_empty());
        assert_eq!(state.workspace.templates.len(), 1);
    }
    #[test]
    fn invalid_references_and_duplicate_origins_do_not_modify_storage() {
        let mut store = store();
        save(&mut store, workspace(), 0).unwrap();
        let mut data = workspace();
        data.cycles[0].sessions[0].meso_cycle_id = Some("missing".into());
        assert!(save(&mut store, data, 1).is_err());
        let mut data = workspace();
        let mut duplicate = data.cycles[0].sessions[0].clone();
        duplicate.id = "different".into();
        duplicate.contents.clear();
        data.cycles[0].sessions.push(duplicate);
        assert!(save(&mut store, data, 1).is_err());
        assert_eq!(store.load().unwrap().revision, 1);
    }
    #[test]
    fn stale_writes_are_conflicts() {
        let mut store = store();
        save(&mut store, workspace(), 0).unwrap();
        assert!(matches!(
            save(&mut store, workspace(), 0).unwrap_err().code,
            ErrorCode::Conflict
        ));
        assert_eq!(store.load().unwrap().revision, 1);
    }
    #[test]
    fn backup_restore_preserves_complete_data_and_retains_previous_document() {
        let mut store = store();
        save(&mut store, workspace(), 0).unwrap();
        let backup = store.backup().unwrap();
        save(&mut store, Workspace::default(), 1).unwrap();
        let restored = store.restore(&backup, 2).unwrap();
        assert_eq!(restored.workspace.cycles.len(), 1);
        assert_eq!(
            store
                .connection
                .query_row("SELECT count(*) FROM recovery", [], |r| r.get::<_, u32>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&store.backup().unwrap()).unwrap(),
            serde_json::json!({"formatVersion": 2, "workspace": workspace()})
        );
    }

    #[test]
    fn recovery_is_accessible_and_preserves_current_state_in_turn() {
        let mut store = store();
        assert!(store.recover(0).is_err());
        save(&mut store, workspace(), 0).unwrap();
        let empty = serde_json::to_string(&Backup {
            format_version: 2,
            workspace: Workspace::default(),
        })
        .unwrap();
        store.restore(&empty, 1).unwrap();
        assert!(store.load().unwrap().workspace.cycles.is_empty());
        store.recover(2).unwrap();
        assert_eq!(store.load().unwrap().workspace.cycles.len(), 1);
        store.recover(3).unwrap();
        assert!(store.load().unwrap().workspace.cycles.is_empty());
    }

    #[test]
    fn malformed_backups_leave_existing_data_unchanged() {
        let mut store = store();
        save(&mut store, workspace(), 0).unwrap();
        for data in [
            "{}".to_string(),
            FIXTURE.replace("\"legacyArrowCount\": 80", "\"arrowCount\": 101"),
            FIXTURE.replace("\"type\": \"VP2\"", "\"type\": \"unknown\""),
            FIXTURE.replace("2026-09-29", "2026-02-30"),
        ] {
            assert!(store.restore(&data, 1).is_err());
        }
        assert_eq!(store.load().unwrap().revision, 1);
    }
    #[test]
    fn failed_restore_rolls_back_recovery_and_document_together() {
        let mut store = store();
        save(&mut store, workspace(), 0).unwrap();
        store.connection.execute_batch("CREATE TRIGGER fail_write BEFORE UPDATE ON documents BEGIN SELECT RAISE(ABORT, 'simulated disk failure'); END;").unwrap();
        assert!(store.restore(FIXTURE, 1).is_err());
        assert_eq!(store.load().unwrap().revision, 1);
        assert_eq!(
            store
                .connection
                .query_row("SELECT count(*) FROM recovery", [], |r| r.get::<_, u32>(0))
                .unwrap(),
            0
        );
    }
    #[test]
    fn corrupt_stored_values_produce_mapping_errors() {
        let mut store = store();
        save(&mut store, workspace(), 0).unwrap();
        store
            .connection
            .execute("UPDATE documents SET payload='{}'", [])
            .unwrap();
        assert!(matches!(
            store.load().unwrap_err().code,
            ErrorCode::InvalidStoredValue
        ));
    }
    #[test]
    fn backup_restore_can_replace_a_damaged_live_document() {
        let mut store = store();
        save(&mut store, workspace(), 0).unwrap();
        store
            .connection
            .execute("UPDATE documents SET payload = ?1", [r#"{"damaged":true}"#])
            .unwrap();

        assert_eq!(store.restore(FIXTURE, 1).unwrap().revision, 2);
        let recovery: String = store
            .connection
            .query_row("SELECT payload FROM recovery", [], |row| row.get(0))
            .unwrap();
        let recovery: serde_json::Value = serde_json::from_str(&recovery).unwrap();
        assert_eq!(recovery["damaged"], true);
        assert!(recovery["sessionTypeColors"].is_object());
    }
    #[test]
    fn disk_reopen_and_schema_version_preserve_edits() {
        let path = std::env::temp_dir().join(format!(
            "ankerzug-test-{}-{}.sqlite3",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        {
            let mut store = Store::open(&path).unwrap();
            let mut data = workspace();
            data.cycles[0].sessions[0].contents[0].material = "Bogen, Theraband".into();
            data.cycles[0].sessions[0].contents[0].content =
                "Technik\nAnkerpunkt stabilisieren".into();
            data.templates[0].contents[0].material = "Scheibe".into();
            save(&mut store, data, 0).unwrap();
        }
        {
            let store = Store::open(&path).unwrap();
            let data = store.load().unwrap().workspace;
            assert_eq!(
                data.cycles[0].sessions[0].contents[0].material,
                "Bogen, Theraband"
            );
            assert_eq!(
                data.cycles[0].sessions[0].contents[0].content,
                "Technik\nAnkerpunkt stabilisieren"
            );
            assert_eq!(data.templates[0].contents[0].material, "Scheibe");
            let mut restored = self::store();
            restored.restore(&store.backup().unwrap(), 0).unwrap();
            assert_eq!(restored.backup().unwrap(), store.backup().unwrap());
            assert_eq!(
                store.load().unwrap().workspace.cycles[0].name,
                "Hallensaison 2026"
            );
            assert_eq!(
                store
                    .connection
                    .query_row("PRAGMA user_version", [], |r| r.get::<_, u32>(0))
                    .unwrap(),
                SQLITE_SCHEMA_VERSION
            );
        }
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn backup_restores_after_database_reset_and_rejects_unknown_format_version() {
        let path = std::env::temp_dir().join(format!(
            "ankerzug-reset-{}-{}.sqlite3",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let expected = workspace();
        let (backup, unsupported_backup) = {
            let mut store = Store::open(&path).unwrap();
            save(&mut store, expected.clone(), 0).unwrap();
            let backup = store.backup().unwrap();
            let unsupported = backup.replace("\"formatVersion\": 2", "\"formatVersion\": 999");
            (backup, unsupported)
        };

        std::fs::remove_file(&path).unwrap();

        let mut restored = Store::open(&path).unwrap();
        assert_eq!(
            restored
                .connection
                .query_row("PRAGMA user_version", [], |row| row.get::<_, u32>(0))
                .unwrap(),
            SQLITE_SCHEMA_VERSION
        );
        let snapshot = restored.restore(&backup, 0).unwrap();
        assert_eq!(
            to_payload(&snapshot.workspace).unwrap(),
            to_payload(&expected).unwrap()
        );
        assert_eq!(snapshot.revision, 1);
        assert!(restored.restore(&unsupported_backup, 1).is_err());
        drop(restored);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn unknown_future_schema_is_not_reset() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch("PRAGMA user_version=13").unwrap();
        assert!(Store::from_connection(connection).is_err());
    }
    #[test]
    fn date_time_and_integer_boundaries_are_structural() {
        assert!(valid_date("2024-02-29"));
        for date in [
            "2026-02-29",
            "2026-02-30",
            "0000-01-01",
            "2026-13-01",
            "６６６６-01-01",
        ] {
            assert!(!valid_date(date));
        }
        assert!(valid_time("23:59"));
        for time in ["24:00", "18:60", "6:00", "１８:00"] {
            assert!(!valid_time(time));
        }
        assert!(
            serde_json::from_str::<Backup>(
                &FIXTURE.replace("\"durationMinutes\": 30", "\"durationMinutes\": -1")
            )
            .is_err()
        );
    }
}
