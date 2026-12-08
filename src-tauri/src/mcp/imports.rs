use std::{fs, io, path::Path};

const INVALID_DIRECTORY: &str = "Der MCP-Importordner konnte nicht geöffnet werden.";

pub(super) fn prepare_directory(directory: &Path) -> Result<(), String> {
    match fs::create_dir(directory) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(_) => return Err(INVALID_DIRECTORY.into()),
    }
    let metadata = fs::symlink_metadata(directory).map_err(|_| INVALID_DIRECTORY)?;
    if !metadata.is_dir() {
        return Err(INVALID_DIRECTORY.into());
    }
    Ok(())
}

pub(super) fn read(
    directory: &Path,
    filename: &str,
    suffix: &str,
    limit: usize,
) -> Result<String, String> {
    if !filename.starts_with(|c: char| c.is_ascii_alphanumeric())
        || filename.len() > 200
        || !filename.ends_with(suffix)
        || !filename
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
    {
        return Err("Ungültiger Dateiname für den MCP-Import.".into());
    }
    let root = directory.canonicalize().map_err(|_| INVALID_DIRECTORY)?;
    let parent = directory
        .parent()
        .ok_or(INVALID_DIRECTORY)?
        .canonicalize()
        .map_err(|_| INVALID_DIRECTORY)?;
    if directory.file_name().map(|name| parent.join(name)).as_ref() != Some(&root) {
        return Err(INVALID_DIRECTORY.into());
    }
    let candidate = root.join(filename);
    let unavailable = "Die Paketdatei wurde im MCP-Importordner nicht gefunden.";
    let metadata = fs::symlink_metadata(&candidate).map_err(|_| unavailable)?;
    if !metadata.is_file() {
        return Err("Für den MCP-Import ist eine reguläre Datei erforderlich.".into());
    }
    let path = candidate.canonicalize().map_err(|_| unavailable)?;
    if path.parent() != Some(root.as_path()) {
        return Err("Die Paketdatei muss im MCP-Importordner liegen.".into());
    }
    crate::plan_exchange::read_package_contents(&path, limit).map_err(|error| error.message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_bounded_utf8_packages_from_the_import_directory() {
        let temp = tempfile::tempdir().unwrap();
        let directory = temp.path().join("mcp-import");
        prepare_directory(&directory).unwrap();
        let name = "plan.vorlagen.json";
        fs::write(directory.join(name), "{}").unwrap();
        assert_eq!(read(&directory, name, ".vorlagen.json", 2).unwrap(), "{}");
        assert!(read(&directory, name, ".vorlagen.json", 1).is_err());
        assert!(read(&directory, name, ".spiele.json", 2).is_err());
        for invalid in [
            "../plan.vorlagen.json",
            "sub/plan.vorlagen.json",
            "C:plan.vorlagen.json",
            "a\\p.vorlagen.json",
        ] {
            assert!(read(&directory, invalid, ".vorlagen.json", 2).is_err());
        }
        fs::write(directory.join(name), [0xff]).unwrap();
        assert!(read(&directory, name, ".vorlagen.json", 2).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinked_package_and_import_directory() {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let directory = temp.path().join("mcp-import");
        prepare_directory(&directory).unwrap();
        let outside = temp.path().join("outside");
        fs::write(&outside, "{}").unwrap();
        symlink(outside, directory.join("link.vorlagen.json")).unwrap();
        assert!(read(&directory, "link.vorlagen.json", ".vorlagen.json", 2).is_err());
        let alias = temp.path().join("alias");
        symlink(directory, &alias).unwrap();
        assert!(prepare_directory(&alias).is_err());
    }
}
