//! `grove ext skill …` — SKILL.md folders, installed by linking them into the
//! skill folders of coding agents.

use clap::Subcommand;
use serde_json::{json, Value};

use super::{absolute, enc, enc_path, pick, s, short, table, Ctx, Res};

#[derive(Subcommand, Debug, Clone)]
pub enum SkillCommand {
    /// List Skills from every Source, with how many agents have each
    #[command(visible_alias = "list")]
    Ls {
        /// Only installed Skills, with the agents and scope of each install
        #[arg(long)]
        installed: bool,
        /// Only Skills from this Source
        #[arg(long)]
        source: Option<String>,
    },
    /// Find Skills whose name or description contains a text
    Search { query: String },
    /// Print a Skill's metadata and its SKILL.md
    Show {
        /// Skill name, or <source>/<name> when two Sources have it
        skill: String,
    },
    /// Install a Skill: link it into agents' skill folders
    #[command(after_help = "\
Without --agent the Skill goes to every enabled skill agent (see `grove ext skill agents`).

Examples:
  grove ext skill install pdf
  grove ext skill install anthropic/pdf --agent claude --agent codex
  grove ext skill install pdf --project .")]
    Install {
        /// Skill name, or <source>/<name>
        skill: String,
        /// Agent to install for; repeat for several (default: every enabled agent)
        #[arg(long = "agent", value_name = "ID")]
        agents: Vec<String>,
        /// Install into this project's agent folders instead of globally
        #[arg(long, value_name = "PATH")]
        project: Option<String>,
        /// Replace a Skill of the same name installed from another Source
        #[arg(long)]
        force: bool,
    },
    /// Uninstall a Skill from every agent and project
    #[command(visible_alias = "rm")]
    Uninstall {
        /// Skill name, or <source>/<name>
        skill: String,
    },
    /// The agents Skills are installed into, and their skill folders
    Agents {
        #[command(subcommand)]
        command: Option<AgentsCommand>,
    },
}

#[derive(Subcommand, Debug, Clone)]
pub enum AgentsCommand {
    /// List skill agents (the default)
    #[command(visible_alias = "list")]
    Ls,
    /// Let Skills be installed into this agent
    Enable { id: String },
    /// Stop installing Skills into this agent
    Disable { id: String },
}

pub async fn run(ctx: &Ctx, command: SkillCommand) -> Res {
    match command {
        SkillCommand::Ls {
            installed: true, ..
        } => {
            let installed = ctx.get("/skills/installed").await?;
            if ctx.json_out(&installed) {
                return Ok(());
            }
            let rows = installed
                .as_array()
                .into_iter()
                .flatten()
                .map(|skill| {
                    let mut targets: Vec<String> = skill["agents"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|agent| match agent["project_path"].as_str() {
                            Some(project) => format!("{} ({project})", s(agent, "agent_id")),
                            None => s(agent, "agent_id"),
                        })
                        .collect();
                    targets.dedup();
                    vec![
                        s(skill, "skill_name"),
                        s(skill, "source_name"),
                        targets.join(", "),
                    ]
                })
                .collect();
            table(&["NAME", "SOURCE", "AGENTS"], rows);
            Ok(())
        }
        SkillCommand::Ls { source, .. } => {
            let path = match source {
                Some(source) => format!("/skills/explore?source={}", enc(&source)),
                None => "/skills/explore".to_string(),
            };
            print_catalog(ctx, ctx.get(&path).await?)
        }
        SkillCommand::Search { query } => {
            let found = ctx
                .get(&format!("/skills/explore?search={}", enc(&query)))
                .await?;
            print_catalog(ctx, found)
        }
        SkillCommand::Show { skill } => {
            let entry = find(ctx, &skill).await?;
            let detail = ctx
                .get(&format!(
                    "/skills/explore/{}/{}",
                    enc(&s(&entry, "source")),
                    enc(&s(&entry, "name"))
                ))
                .await?;
            if ctx.json_out(&detail) {
                return Ok(());
            }
            println!("{} ({})", s(&detail, "name"), s(&detail, "source"));
            println!("{}", s(&detail, "description"));
            let agents: Vec<String> = detail["installed_agents"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|a| a.as_str().map(String::from))
                .collect();
            println!(
                "Installed for: {}",
                if agents.is_empty() {
                    "no agents".into()
                } else {
                    agents.join(", ")
                }
            );
            println!("\n{}", s(&detail, "skill_md_content"));
            Ok(())
        }
        SkillCommand::Install {
            skill,
            agents,
            project,
            force,
        } => {
            let entry = find(ctx, &skill).await?;
            let agents = if agents.is_empty() {
                enabled_agents(ctx).await?
            } else {
                agents
            };
            if agents.is_empty() {
                return Err("no skill agent is enabled; see `grove ext skill agents`".to_string());
            }
            let project_path = project.as_deref().map(absolute).transpose()?;
            let installed = ctx
                .post(
                    "/skills/install",
                    json!({
                        "repo_key": s(&entry, "repo_key"),
                        "source_name": s(&entry, "source"),
                        "skill_name": s(&entry, "name"),
                        "repo_path": s(&entry, "repo_path"),
                        "relative_path": s(&entry, "relative_path"),
                        "scope": if project_path.is_some() { "project" } else { "global" },
                        "agents": agents.iter().map(|id| json!({ "agent_id": id })).collect::<Vec<_>>(),
                        "project_path": project_path,
                        "force": force,
                    }),
                )
                .await
                .map_err(|e| {
                    if e.contains("already installed") {
                        format!("{e}. Pass --force to replace it")
                    } else {
                        e
                    }
                })?;
            let place = project_path.map(|p| format!(" in {p}")).unwrap_or_default();
            ctx.done(
                &installed,
                format!(
                    "Installed skill '{}' for {}{place}",
                    s(&entry, "name"),
                    agents.join(", ")
                ),
            );
            Ok(())
        }
        SkillCommand::Uninstall { skill } => {
            let installed = ctx.get("/skills/installed").await?;
            let items: Vec<Value> = installed
                .as_array()
                .into_iter()
                .flatten()
                .map(|i| {
                    json!({
                        "name": s(i, "skill_name"),
                        "source": s(i, "source_name"),
                        "repo_key": s(i, "repo_key"),
                        "repo_path": s(i, "repo_path"),
                    })
                })
                .collect();
            let entry = pick(&items, &skill, "installed skill")?;
            let removed = ctx
                .delete(&format!(
                    "/skills/installed/{}/{}",
                    enc(&s(entry, "repo_key")),
                    enc_path(&s(entry, "repo_path"))
                ))
                .await?;
            ctx.done(
                &removed,
                format!("Uninstalled skill '{}'", s(entry, "name")),
            );
            Ok(())
        }
        SkillCommand::Agents { command } => agents(ctx, command.unwrap_or(AgentsCommand::Ls)).await,
    }
}

async fn agents(ctx: &Ctx, command: AgentsCommand) -> Res {
    let (id, enable) = match command {
        AgentsCommand::Ls => {
            let agents = ctx.get("/skills/agents").await?;
            if ctx.json_out(&agents) {
                return Ok(());
            }
            let rows = agents
                .as_array()
                .into_iter()
                .flatten()
                .map(|agent| {
                    vec![
                        s(agent, "id"),
                        s(agent, "display_name"),
                        if agent["enabled"].as_bool() == Some(true) {
                            "on".into()
                        } else {
                            "off".into()
                        },
                        s(agent, "global_skills_dir"),
                        s(agent, "project_skills_dir"),
                    ]
                })
                .collect();
            table(
                &["ID", "NAME", "ENABLED", "GLOBAL DIR", "PROJECT DIR"],
                rows,
            );
            return Ok(());
        }
        AgentsCommand::Enable { id } => (id, true),
        AgentsCommand::Disable { id } => (id, false),
    };
    let agents = ctx.get("/skills/agents").await?;
    let agent = agents
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| s(a, "id") == id)
        .ok_or_else(|| format!("no skill agent '{id}' (see `grove ext skill agents`)"))?;
    let state = if enable { "enabled" } else { "disabled" };
    if agent["enabled"].as_bool() == Some(enable) {
        ctx.done(agent, format!("Skill agent '{id}' is already {state}"));
        return Ok(());
    }
    let updated = ctx
        .post(&format!("/skills/agents/{}/toggle", enc(&id)), json!({}))
        .await?;
    ctx.done(&updated, format!("Skill agent '{id}' {state}"));
    Ok(())
}

async fn enabled_agents(ctx: &Ctx) -> Res<Vec<String>> {
    Ok(ctx
        .get("/skills/agents")
        .await?
        .as_array()
        .into_iter()
        .flatten()
        .filter(|a| a["enabled"].as_bool() == Some(true))
        .map(|a| s(a, "id"))
        .collect())
}

async fn find(ctx: &Ctx, wanted: &str) -> Res<Value> {
    let catalog = ctx.get("/skills/explore").await?;
    let items = catalog.as_array().cloned().unwrap_or_default();
    pick(&items, wanted, "skill").cloned()
}

fn print_catalog(ctx: &Ctx, skills: Value) -> Res {
    if ctx.json_out(&skills) {
        return Ok(());
    }
    let rows = skills
        .as_array()
        .into_iter()
        .flatten()
        .map(|skill| {
            let count = skill["installed_agent_count"].as_u64().unwrap_or(0);
            vec![
                s(skill, "name"),
                s(skill, "source"),
                if count == 0 {
                    String::new()
                } else {
                    format!("{count}/{}", s(skill, "total_agents"))
                },
                short(&s(skill, "description"), 70),
            ]
        })
        .collect();
    table(&["NAME", "SOURCE", "AGENTS", "DESCRIPTION"], rows);
    Ok(())
}
