//! The `grove-apps` Skill Grove ships: when to build an App and in what order.
//! Installed for the user's Agents once; removing it sticks.

use crate::operations::skills as ops;
use crate::storage::skills;

const SOURCE: &str = "grove";
const NAME: &str = "grove-apps";
const TEXT: &str = include_str!("assets/SKILL.md");

/// Write the current text, and on the first run install it.
pub fn sync() {
    if let Err(error) = try_sync() {
        eprintln!("[apps] could not set up the {NAME} skill: {error}");
    }
}

fn try_sync() -> crate::error::Result<()> {
    let base = crate::storage::grove_dir().join("builtin-skills");
    let file = base.join(NAME).join("SKILL.md");
    if std::fs::read_to_string(&file).ok().as_deref() != Some(TEXT) {
        std::fs::create_dir_all(base.join(NAME))?;
        std::fs::write(&file, TEXT)?;
    }
    // Kept beside the text: "already offered", so an uninstall is final.
    let offered = base.join(".installed");
    if offered.exists() {
        return Ok(());
    }
    if skills::load_sources()
        .sources
        .iter()
        .any(|source| source.name == SOURCE)
    {
        return Ok(()); // The user has a source by this name; leave it be.
    }
    let source = ops::add_local_source(SOURCE, &base.display().to_string())?;
    let agents: Vec<ops::InstallAgentEntry> = skills::get_all_agents()
        .into_iter()
        .filter(|agent| agent.enabled)
        // Installing replaces what is there, so skip a skill of the same name.
        .filter(|agent| {
            let dir = crate::storage::workspace::expand_tilde(&agent.global_skills_dir);
            std::path::Path::new(&dir)
                .join(NAME)
                .symlink_metadata()
                .is_err()
        })
        .map(|agent| ops::InstallAgentEntry { agent_id: agent.id })
        .collect();
    if !agents.is_empty() {
        ops::install_skill(&ops::InstallRequest {
            repo_key: source.repo_key,
            source_name: SOURCE.into(),
            skill_name: NAME.into(),
            repo_path: NAME.into(),
            relative_path: NAME.into(),
            scope: "global".into(),
            agents,
            project_path: None,
            force: false,
        })?;
    }
    std::fs::write(offered, "")?;
    Ok(())
}
