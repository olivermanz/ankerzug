use crate::models::{Game, MacroCycle, Template, Workspace};
use crate::storage::{
    AppError, ErrorCode, Result, validate, validate_portable_content_attachments,
};
use serde::{Deserialize, Serialize};
use std::io::Read;
use tauri_plugin_dialog::DialogExt;

const LIMIT: usize = 20 * 1024 * 1024;
fn storage_error(message: String) -> AppError {
    AppError {
        code: ErrorCode::Storage,
        message,
    }
}
fn invalid(message: &str) -> AppError {
    AppError {
        code: ErrorCode::InvalidInput,
        message: message.into(),
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MacroCyclePackage {
    kind: String,
    format_version: u32,
    data_version: u32,
    cycle: MacroCycle,
    templates: Vec<Template>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    games: Vec<Game>,
}
pub fn parse_package(contents: &str) -> Result<MacroCyclePackage> {
    if contents.len() > crate::games::PACKAGE_LIMIT {
        return Err(invalid(
            "Makrozyklus-Paket überschreitet die erlaubte Größe.",
        ));
    }
    let mut value: serde_json::Value = serde_json::from_str(contents)
        .map_err(|e| invalid(&format!("Ungültiges Makrozyklus-Paket: {e}")))?;
    let templates = value
        .get("templates")
        .cloned()
        .unwrap_or_else(|| serde_json::json!([]));
    if let Some(cycle) = value.get_mut("cycle") {
        let mut workspace = serde_json::json!({"cycles": [cycle.take()], "templates": templates});
        crate::storage::normalize_workspace_value(&mut workspace);
        value["cycle"] = workspace["cycles"][0].take();
        value["templates"] = workspace["templates"].take();
    }
    let package: MacroCyclePackage = serde_json::from_value(value)
        .map_err(|e| invalid(&format!("Ungültiges Makrozyklus-Paket: {e}")))?;
    if package.kind != "ankerzug-macrocycle"
        || ![1, 2, 3, 4].contains(&package.format_version)
        || package.data_version != 2
    {
        return Err(invalid("Nicht unterstützte Makrozyklus-Paketversion."));
    }
    if package.format_version == 1 && !package.games.is_empty() {
        return Err(invalid("Spieldaten erfordern Paketformat 2."));
    }
    if package.format_version < 3 && !package.cycle.individual_plans.is_empty() {
        return Err(invalid("Individualtraining erfordert Paketformat 3."));
    }
    let workspace = Workspace {
        games: package.games.clone(),
        cycles: vec![package.cycle.clone()],
        templates: package.templates.clone(),
        session_type_colors: crate::models::default_session_type_colors(),
        training_area_colors: crate::training_areas::default_colors(),
        planning_template: None,
    };
    validate(&workspace)?;
    validate_portable_content_attachments(&workspace)?;
    Ok(package)
}
#[tauri::command]
pub fn validate_macrocycle_package(contents: String) -> Result<MacroCyclePackage> {
    parse_package(&contents)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplatePackage {
    kind: String,
    format_version: u32,
    data_version: u32,
    templates: Vec<Template>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    games: Vec<Game>,
}
pub(crate) fn parse_template_package(contents: &str) -> Result<TemplatePackage> {
    if contents.len() > crate::games::PACKAGE_LIMIT {
        return Err(invalid("Vorlagen-Paket überschreitet die erlaubte Größe."));
    }
    let mut value: serde_json::Value = serde_json::from_str(contents)
        .map_err(|e| invalid(&format!("Ungültiges Vorlagen-Paket: {e}")))?;
    crate::storage::normalize_workspace_value(&mut value);
    let package: TemplatePackage = serde_json::from_value(value)
        .map_err(|e| invalid(&format!("Ungültiges Vorlagen-Paket: {e}")))?;
    if package.kind != "ankerzug-templates"
        || ![1, 2].contains(&package.format_version)
        || package.data_version != 2
    {
        return Err(invalid("Nicht unterstützte Vorlagen-Paketversion."));
    }
    if package.templates.is_empty() {
        return Err(invalid("Vorlagen-Paket enthält keine Vorlagen."));
    }
    if package.format_version == 1 && !package.games.is_empty() {
        return Err(invalid("Spieldaten erfordern Paketformat 2."));
    }
    let workspace = Workspace {
        games: package.games.clone(),
        cycles: vec![],
        templates: package.templates.clone(),
        session_type_colors: crate::models::default_session_type_colors(),
        training_area_colors: crate::training_areas::default_colors(),
        planning_template: None,
    };
    validate(&workspace)?;
    validate_portable_content_attachments(&workspace)?;
    Ok(package)
}
pub(crate) fn pick_package_contents(
    app: &tauri::AppHandle,
    title: &str,
    limit: usize,
) -> Result<Option<String>> {
    let Some(selected) = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter("Ankerzug-Paket", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = selected
        .into_path()
        .map_err(|e| storage_error(format!("Datei nicht erreichbar: {e}")))?;
    read_package_contents(&path, limit).map(Some)
}

pub(crate) fn read_package_contents(path: &std::path::Path, limit: usize) -> Result<String> {
    let file = std::fs::File::open(path)?;
    let mut bytes = Vec::new();
    file.take((limit + 1) as u64).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(invalid("Paket überschreitet die erlaubte Größe."));
    }
    String::from_utf8(bytes).map_err(|_| invalid("Paket muss UTF-8 enthalten."))
}
#[tauri::command]
pub async fn read_macrocycle_package(app: tauri::AppHandle) -> Result<Option<MacroCyclePackage>> {
    tauri::async_runtime::spawn_blocking(move || {
        pick_package_contents(
            &app,
            "Makrozyklus-Paket importieren",
            crate::games::PACKAGE_LIMIT,
        )?
        .map(|contents| parse_package(&contents))
        .transpose()
    })
    .await
    .map_err(|e| storage_error(format!("Import konnte nicht geöffnet werden: {e}")))?
}
#[tauri::command]
pub async fn read_template_package(app: tauri::AppHandle) -> Result<Option<TemplatePackage>> {
    tauri::async_runtime::spawn_blocking(move || {
        pick_package_contents(
            &app,
            "Vorlagen-Paket importieren",
            crate::games::PACKAGE_LIMIT,
        )?
        .map(|contents| parse_template_package(&contents))
        .transpose()
    })
    .await
    .map_err(|e| storage_error(format!("Import konnte nicht geöffnet werden: {e}")))?
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Games,
    Templates,
    Package,
    Markdown,
    Csv,
    Ics,
    Pdf,
}
impl ExportFormat {
    fn extension(&self) -> &'static str {
        match self {
            Self::Games | Self::Templates | Self::Package => "json",
            Self::Markdown => "md",
            Self::Csv => "csv",
            Self::Ics => "ics",
            Self::Pdf => "pdf",
        }
    }
}
fn validate_export(format: &ExportFormat, filename: &str, bytes: &[u8]) -> Result<()> {
    if filename.is_empty()
        || filename.len() > 400
        || !filename.ends_with(&format!(".{}", format.extension()))
        || filename
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
    {
        return Err(invalid("Ungültiger Export-Dateiname."));
    }
    let limit = if matches!(
        format,
        ExportFormat::Games | ExportFormat::Templates | ExportFormat::Package
    ) {
        crate::games::PACKAGE_LIMIT
    } else {
        LIMIT
    };
    if bytes.is_empty() || bytes.len() > limit {
        return Err(invalid(
            "Export überschreitet die erlaubte Größe oder ist leer.",
        ));
    }
    match format {
        ExportFormat::Games => {
            crate::games::parse_package(
                std::str::from_utf8(bytes).map_err(|_| invalid("Paket muss UTF-8 enthalten."))?,
            )?;
        }
        ExportFormat::Templates => {
            parse_template_package(
                std::str::from_utf8(bytes).map_err(|_| invalid("Paket muss UTF-8 enthalten."))?,
            )?;
        }
        ExportFormat::Pdf => crate::pdf_export::validate(filename, bytes)?,
        ExportFormat::Package => {
            parse_package(
                std::str::from_utf8(bytes).map_err(|_| invalid("Paket muss UTF-8 enthalten."))?,
            )?;
        }
        ExportFormat::Markdown | ExportFormat::Csv | ExportFormat::Ics => {
            let text = std::str::from_utf8(bytes)
                .map_err(|_| invalid("Text-Export muss UTF-8 enthalten."))?;
            if matches!(format, ExportFormat::Ics)
                && (!text.starts_with("BEGIN:VCALENDAR\r\n")
                    || !text.ends_with("END:VCALENDAR\r\n"))
            {
                return Err(invalid("Ungültiger Kalenderexport."));
            }
        }
    }
    Ok(())
}
fn save_export_file(
    app: &tauri::AppHandle,
    title: &str,
    filter: &str,
    extension: &str,
    filename: &str,
    bytes: &[u8],
) -> Result<Option<String>> {
    let Some(selected) = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter(filter, &[extension])
        .set_file_name(filename)
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = selected
        .into_path()
        .map_err(|e| storage_error(format!("Exportziel nicht erreichbar: {e}")))?;
    crate::pdf_export::write_export(&path, bytes)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub async fn export_plan_file(
    app: tauri::AppHandle,
    format: ExportFormat,
    filename: String,
    bytes: Vec<u8>,
) -> Result<Option<String>> {
    validate_export(&format, &filename, &bytes)?;
    if matches!(format, ExportFormat::Pdf) {
        crate::pdf_export::export_pdf(app, filename, bytes).await?;
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let title = match format {
            ExportFormat::Games => "Trainingsspiele exportieren",
            ExportFormat::Templates => "Trainingseinheit-Vorlagen exportieren",
            _ => "Trainingsplan exportieren",
        };
        save_export_file(
            &app,
            title,
            "Trainingsplan",
            format.extension(),
            &filename,
            &bytes,
        )
    })
    .await
    .map_err(|e| storage_error(format!("Export fehlgeschlagen: {e}")))?
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportSkill {
    Templates,
    Games,
}

impl ImportSkill {
    fn archive(&self) -> (&'static str, &'static [u8]) {
        match self {
            Self::Templates => (
                "ankerzug-template-import.zip",
                include_bytes!("../../skills/ankerzug-template-import.zip"),
            ),
            Self::Games => (
                "ankerzug-game-import.zip",
                include_bytes!("../../skills/ankerzug-game-import.zip"),
            ),
        }
    }
}

#[tauri::command]
pub async fn save_import_skill(
    app: tauri::AppHandle,
    skill: ImportSkill,
) -> Result<Option<String>> {
    let (filename, bytes) = skill.archive();
    tauri::async_runtime::spawn_blocking(move || {
        save_export_file(
            &app,
            "Chat-Skill speichern",
            "ZIP-Archiv",
            "zip",
            filename,
            bytes,
        )
    })
    .await
    .map_err(|error| {
        storage_error(format!(
            "Chat-Skill konnte nicht gespeichert werden: {error}"
        ))
    })?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::SaveInput;
    use crate::storage::Store;
    #[test]
    fn bundled_import_skills_match_the_mcp_source_documents() {
        for (skill, instructions, reference, contract) in [
            (
                ImportSkill::Templates,
                include_str!("../../skills/ankerzug-template-import/SKILL.md"),
                "TEMPLATE_IMPORT_FORMAT.md",
                include_str!(
                    "../../skills/ankerzug-template-import/references/TEMPLATE_IMPORT_FORMAT.md"
                ),
            ),
            (
                ImportSkill::Games,
                include_str!("../../skills/ankerzug-game-import/SKILL.md"),
                "GAME_IMPORT_FORMAT.md",
                include_str!("../../skills/ankerzug-game-import/references/GAME_IMPORT_FORMAT.md"),
            ),
        ] {
            let (filename, bytes) = skill.archive();
            let folder = filename.strip_suffix(".zip").unwrap();
            let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes)).unwrap();
            assert_eq!(archive.len(), 2);
            for (relative_path, expected) in [
                ("SKILL.md".to_string(), instructions),
                (format!("references/{reference}"), contract),
            ] {
                let mut text = String::new();
                archive
                    .by_name(&format!("{folder}/{relative_path}"))
                    .unwrap()
                    .read_to_string(&mut text)
                    .unwrap();
                assert_eq!(text, expected);
            }
        }
    }

    fn package() -> serde_json::Value {
        let backup: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/workspace-v2.json")).unwrap();
        serde_json::json!({"kind":"ankerzug-macrocycle","formatVersion":1,"dataVersion":2,"cycle":backup["workspace"]["cycles"][0],"templates":backup["workspace"]["templates"]})
    }
    #[test]
    fn template_contract_is_lossless_strict_and_rejects_wrong_package_kinds() {
        let contents = include_str!("../../fixtures/templates-package-v1.json");
        let value: serde_json::Value = serde_json::from_str(contents).unwrap();
        let result = serde_json::to_value(parse_template_package(contents).unwrap()).unwrap();
        assert_eq!(result, value);
        assert!(
            validate_export(
                &ExportFormat::Templates,
                "plan.vorlagen.json",
                contents.as_bytes()
            )
            .is_ok()
        );
        assert!(parse_template_package(&package().to_string()).is_err());
        assert!(parse_package(contents).is_err());
        for key in ["kind", "formatVersion", "dataVersion", "unknown"] {
            let mut invalid = value.clone();
            invalid[key] = serde_json::json!(99);
            assert!(parse_template_package(&invalid.to_string()).is_err());
        }
        let mut invalid = value.clone();
        invalid["templates"] = serde_json::json!([]);
        assert!(parse_template_package(&invalid.to_string()).is_err());
        invalid = value.clone();
        invalid["templates"][0]["contents"][0]["durationMinutes"] = serde_json::json!(0);
        assert!(parse_template_package(&invalid.to_string()).is_err());
        invalid = value.clone();
        invalid["templates"][0]["sessionType"] = serde_json::json!("future");
        assert!(parse_template_package(&invalid.to_string()).is_err());
        invalid = value.clone();
        invalid["templates"]
            .as_array_mut()
            .unwrap()
            .push(value["templates"][0].clone());
        assert!(parse_template_package(&invalid.to_string()).is_err());
    }
    #[test]
    fn template_import_keeps_legacy_areas_independent_of_focus_and_content_type() {
        let mut package: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/templates-package-v1.json")).unwrap();
        let template = &mut package["templates"][0];
        template["areas"] = serde_json::json!(["REGENERATION"]);
        template["contents"][0]["areas"] = serde_json::json!(["ATHLETIK"]);
        let imported = parse_template_package(&package.to_string()).unwrap();
        assert_eq!(serde_json::to_value(imported).unwrap(), package);
    }

    #[test]
    fn older_packages_normalize_block_types_in_templates_sessions_and_baselines() {
        let mut templates: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/templates-package-v1.json")).unwrap();
        templates["templates"][0]["contents"][0]["category"] = "Regeneration".into();
        let parsed = parse_template_package(&templates.to_string()).unwrap();
        assert_eq!(parsed.templates[0].contents[0].category, "Pause");

        let backup: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/workspace-regeneration.json"))
                .unwrap();
        let mut macrocycle = package();
        macrocycle["cycle"] = backup["workspace"]["cycles"][0].clone();
        let session = &mut macrocycle["cycle"]["sessions"][0];
        session["contents"][0]["category"] = "Regeneration".into();
        session["generationBaseline"]["contents"][0]["category"] = "Koordination".into();
        macrocycle["templates"][0]["contents"][0]["category"] = "Technik".into();
        let parsed = parse_package(&macrocycle.to_string()).unwrap();
        assert_eq!(parsed.templates[0].contents[0].category, "ET");
        assert_eq!(parsed.cycle.sessions[0].contents[0].category, "Pause");
        let baseline = parsed.cycle.sessions[0]
            .generation_baseline
            .as_ref()
            .unwrap();
        assert_eq!(baseline.contents[0].category, "SKT");
    }

    #[test]
    fn portable_packages_require_consistent_embedded_content_pdf_data() {
        let mut packet = package();
        let attachment = serde_json::json!({
            "id": "exercise-pdf", "filename": "Aufgabe.pdf", "bytes": b"%PDF-1.7\n%%EOF"
        });
        packet["templates"][0]["contents"][0]["attachment"] = attachment.clone();
        packet["cycle"]["sessions"][0]["contents"][0]["attachment"] = attachment;
        assert!(parse_package(&packet.to_string()).is_ok());
        let first = &mut packet["templates"][0]["contents"][0]["attachment"];
        first["bytes"] = serde_json::json!(b"%PDF-1.4\n%%EOF");
        assert!(parse_package(&packet.to_string()).is_err());
        packet["templates"][0]["contents"][0]["attachment"]
            .as_object_mut()
            .unwrap()
            .remove("bytes");
        assert!(parse_package(&packet.to_string()).is_err());
    }

    #[test]
    fn imported_template_copies_persist_and_duplicate_ids_roll_back() {
        let packet = parse_package(&package().to_string()).unwrap();
        let path = std::env::temp_dir().join(format!(
            "ankerzug-template-exchange-{}.sqlite",
            std::process::id()
        ));
        let mut store = Store::open(&path).unwrap();
        let original = Workspace {
            games: vec![],
            session_type_colors: crate::models::default_session_type_colors(),
            training_area_colors: crate::training_areas::default_colors(),
            planning_template: Some(packet.cycle.planning.clone()),
            cycles: vec![packet.cycle],
            templates: packet.templates,
        };
        let saved = store
            .save(SaveInput {
                expected_revision: 0,
                workspace: original.clone(),
                attachments: vec![],
            })
            .unwrap();
        let mut imported =
            parse_template_package(include_str!("../../fixtures/templates-package-v1.json"))
                .unwrap()
                .templates;
        for template in &mut imported {
            template.id = format!("imported-{}", template.id);
            for block in &mut template.contents {
                block.id = format!("imported-{}", block.id);
            }
        }
        let mut merged = original.clone();
        merged.templates.extend(imported);
        let next = store
            .save(SaveInput {
                expected_revision: saved.revision,
                workspace: merged.clone(),
                attachments: vec![],
            })
            .unwrap();
        let mut invalid = merged.clone();
        invalid
            .templates
            .push(merged.templates.last().unwrap().clone());
        assert!(
            store
                .save(SaveInput {
                    expected_revision: next.revision,
                    workspace: invalid,
                    attachments: vec![]
                })
                .is_err()
        );
        drop(store);
        let reopened = Store::open(&path).unwrap().load().unwrap();
        assert_eq!(reopened.revision, next.revision);
        assert_eq!(
            serde_json::to_value(reopened.workspace).unwrap(),
            serde_json::to_value(merged).unwrap()
        );
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn package_round_trip_strict_versions_references_and_compatibility() {
        let value = package();
        let parsed = parse_package(&value.to_string()).unwrap();
        let result = serde_json::to_value(parsed).unwrap();
        // Additive default fields may serialize; every existing compatibility value survives.
        assert_eq!(result["cycle"]["weeks"], value["cycle"]["weeks"]);
        assert_eq!(result["cycle"]["goals"], value["cycle"]["goals"]);
        let mut expected = value["cycle"]["sessions"].clone();
        expected[0]["contents"][0]["category"] = "Aufwärmen/Einschießen".into();
        assert_eq!(result["cycle"]["sessions"], expected);
        for key in ["kind", "formatVersion", "dataVersion", "unknown"] {
            let mut invalid = value.clone();
            invalid[key] = serde_json::json!(99);
            assert!(parse_package(&invalid.to_string()).is_err());
        }
        let mut invalid = value.clone();
        invalid["cycle"]["mainCompetitionId"] = serde_json::json!("missing");
        assert!(parse_package(&invalid.to_string()).is_err());
        assert!(parse_package("{bad").is_err());
    }

    #[test]
    fn macrocycle_package_v3_migrates_tasks_and_v4_round_trips_individual_training() {
        let mut value = package();
        value["cycle"]["individualPlans"] =
            serde_json::to_value(crate::individual_training::fixture_plans()).unwrap();
        for older in [1, 2] {
            value["formatVersion"] = older.into();
            assert!(parse_package(&value.to_string()).is_err());
        }
        value["formatVersion"] = 3.into();
        let result = serde_json::to_value(parse_package(&value.to_string()).unwrap()).unwrap();
        assert_eq!(
            result["cycle"]["individualPlans"],
            value["cycle"]["individualPlans"]
        );
        let mut current = result;
        current["formatVersion"] = 4.into();
        assert_eq!(
            serde_json::to_value(parse_package(&current.to_string()).unwrap()).unwrap(),
            current
        );
        let mut legacy = value.clone();
        legacy["cycle"]["individualPlans"][0]["tasks"][0]["sessionType"] = "BAT-WE".into();
        legacy["cycle"]["individualPlans"][0]["tasks"][0]
            .as_object_mut()
            .unwrap()
            .remove("title");
        let legacy = parse_package(&legacy.to_string()).unwrap();
        assert_eq!(
            legacy.cycle.individual_plans[0].tasks[0]
                .session_type
                .as_str(),
            "WKT"
        );
        assert_eq!(
            legacy.cycle.individual_plans[0].tasks[0].title,
            crate::models::DEFAULT_INDIVIDUAL_TRAINING_TASK_TITLE
        );
        let mut no_description = value.clone();
        no_description["cycle"]["individualPlans"][0]["tasks"][0]
            .as_object_mut()
            .unwrap()
            .remove("description");
        let no_description = parse_package(&no_description.to_string()).unwrap();
        assert!(
            no_description.cycle.individual_plans[0].tasks[0]
                .description
                .is_empty()
        );

        for (path, invalid) in [
            ("/cycle/individualPlans/0/ageClass", "invalid".into()),
            (
                "/cycle/individualPlans/0/tasks/0/sessionType",
                "training".into(),
            ),
            ("/cycle/individualPlans/0/tasks/0/status", "planned".into()),
            (
                "/cycle/individualPlans/0/tasks/0/arrowCount",
                serde_json::json!(0.5),
            ),
        ] {
            let mut malformed = value.clone();
            *malformed.pointer_mut(path).unwrap() = invalid;
            assert!(parse_package(&malformed.to_string()).is_err());
        }
    }
    #[test]
    fn legacy_package_discards_retired_material_fields_but_keeps_block_material() {
        let mut value = package();
        value["cycle"]["materialChanges"] = serde_json::json!([{
            "id": "retired-change",
            "date": "2026-12-01",
            "major": true,
            "component": "Sehne",
            "description": "Neues Setup",
            "oldValue": "A",
            "newValue": "B",
            "notes": ""
        }]);
        value["cycle"]["planning"]["materialLookbackDays"] = serde_json::json!(14);
        value["cycle"]["planning"]["phases"][0]["capabilities"]["materialWarning"] =
            serde_json::json!(false);
        value["cycle"]["sessions"][0]["contents"][0]["material"] =
            serde_json::json!("Bogen, Theraband");
        let parsed = parse_package(&value.to_string()).unwrap();
        let cycle = serde_json::to_value(parsed.cycle).unwrap();
        assert!(cycle.get("materialChanges").is_none());
        assert!(cycle["planning"].get("materialLookbackDays").is_none());
        assert!(
            cycle["planning"]["phases"][0]["capabilities"]
                .get("materialWarning")
                .is_none()
        );
        assert_eq!(
            cycle["sessions"][0]["contents"][0]["material"],
            "Bogen, Theraband"
        );
    }
    #[test]
    fn import_aggregate_is_atomic_on_collision_and_stale_revision() {
        let packet = parse_package(&package().to_string()).unwrap();
        let path =
            std::env::temp_dir().join(format!("ankerzug-exchange-{}.sqlite", std::process::id()));
        let mut store = Store::open(&path).unwrap();
        let workspace = Workspace {
            games: vec![],
            cycles: vec![packet.cycle.clone()],
            templates: packet.templates.clone(),
            session_type_colors: crate::models::default_session_type_colors(),
            training_area_colors: crate::training_areas::default_colors(),
            planning_template: None,
        };
        let saved = store
            .save(SaveInput {
                expected_revision: 0,
                workspace: workspace.clone(),
                attachments: vec![],
            })
            .unwrap();
        let mut duplicate = workspace.clone();
        duplicate.cycles.push(packet.cycle);
        assert!(
            store
                .save(SaveInput {
                    expected_revision: saved.revision,
                    workspace: duplicate,
                    attachments: vec![]
                })
                .is_err()
        );
        assert!(
            store
                .save(SaveInput {
                    expected_revision: 0,
                    workspace: Workspace {
                        games: vec![],
                        cycles: vec![],
                        templates: vec![],
                        session_type_colors: crate::models::default_session_type_colors(),
                        training_area_colors: crate::training_areas::default_colors(),
                        planning_template: None,
                    },
                    attachments: vec![]
                })
                .is_err()
        );
        assert_eq!(store.load().unwrap().revision, saved.revision);
        drop(store);
        assert_eq!(
            Store::open(&path)
                .unwrap()
                .load()
                .unwrap()
                .workspace
                .cycles
                .len(),
            1
        );
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn export_rejects_paths_wrong_extensions_invalid_utf8_and_oversized_payloads() {
        assert!(validate_export(&ExportFormat::Markdown, "plan.md", "Bögen".as_bytes()).is_ok());
        assert!(validate_export(&ExportFormat::Markdown, "../plan.md", b"text").is_err());
        assert!(validate_export(&ExportFormat::Markdown, "plan.pdf", b"text").is_err());
        assert!(validate_export(&ExportFormat::Csv, "plan.csv", &[255]).is_err());
        assert!(validate_export(&ExportFormat::Ics, "plan.ics", b"not a calendar").is_err());
        assert!(validate_export(&ExportFormat::Markdown, "plan.md", &vec![0; LIMIT + 1]).is_err());
    }
}
