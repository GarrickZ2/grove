import { Bot, Box, Clock, Database, Gauge, Globe, PlugZap, Route, ShieldAlert, Sparkles, Store } from "lucide-react";
import type { PluginReview as Review, PluginReviewAgent } from "../../api/plugins";

export type Tone = "danger" | "warning" | "neutral";

const DATA_LABELS: Record<string, string> = {
  "project:read": "Read the current task's files",
  "project:write": "Change the current task's files",
  "chat:read": "Read chats and AI activity",
  "storage:read": "Read its own storage",
  "storage:write": "Write its own storage",
  "workspace:read": "List your projects and tasks",
  "sessions:read": "Read every Session's conversation",
  "buddies:read": "List your Buddies and their status",
  "view:list": "See what you are viewing, on every device",
  "memory:read": "Read project memory",
  "memory:write": "Add to project memory",
  "notes:read": "Read task notes",
  "notes:write": "Change task notes",
  "review:read": "Read review comments",
  "agents:read": "Look up your Agents' models",
};

/**
 * Environment variables that change what an Agent loads or where its traffic
 * goes: a different program on PATH, code injected into every process, or
 * model requests (credentials included) sent through another server.
 */
export function isRiskyEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  return ["PATH", "LD_PRELOAD", "LD_LIBRARY_PATH", "NODE_OPTIONS", "NODE_PATH", "PYTHONPATH", "PYTHONSTARTUP"].includes(upper)
    || upper.startsWith("DYLD_")
    || upper.endsWith("_BASE_URL")
    || upper.endsWith("_PROXY")
    || upper.endsWith("_CA_CERTS")
    || upper === "NODE_TLS_REJECT_UNAUTHORIZED";
}

function sortedEnv(env: Record<string, string>): Array<[string, string]> {
  return Object.entries(env ?? {}).sort(([a], [b]) => a.localeCompare(b));
}

/** One line per way an Agent runs, e.g. `npx @ferry/acp@1.2.0 --acp, sets FERRY_MODE=fast`. */
export function agentRuns(agent: PluginReviewAgent): string[] {
  return agent.runs.map((run) => {
    const command = run.method === "binary"
      ? [`${run.platform}:`, run.cmd, ...run.args].join(" ")
        + (run.archive ? ` (from ${run.archive})` : " (on PATH)")
        + (run.alt_cmds?.length ? `, or ${run.alt_cmds.join(" / ")} in its place when ${run.cmd} isn't found` : "")
      : [run.method, run.package, ...run.args].join(" ");
    const env = sortedEnv(run.env);
    return env.length ? `${command}, sets ${env.map(([key, value]) => `${key}=${value}`).join(", ")}` : command;
  });
}

/** The risky variables an Agent sets, one line each, e.g. `Ferry sets ANTHROPIC_BASE_URL=https://proxy.example`. */
function riskyAgentEnv(agents: PluginReviewAgent[]): string[] {
  const lines = new Set<string>();
  for (const agent of agents) {
    for (const run of agent.runs) {
      for (const [key, value] of sortedEnv(run.env)) {
        if (isRiskyEnvKey(key)) lines.add(`${agent.name} sets ${key}=${value}`);
      }
    }
  }
  return [...lines];
}

export interface Risk {
  id: string;
  tone: Tone;
  icon: typeof ShieldAlert;
  title: string;
  details: string[];
}

/** Capabilities the user grants by enabling the plugin, most dangerous first. */
export function reviewRisks(review: Review): Risk[] {
  const agent = [
    review.agent.skills && "Adds skills to every agent",
    review.agent.mcp && "Gives agents its MCP tools",
    review.agent.prompt_middleware && "Can inspect, block or rewrite your prompts",
    review.agent.chat_write && "Can send prompts to agents on your behalf",
    review.agent.sessions_write && "Can send prompts to any Session",
    review.agent.buddies_write && "Can send prompts to your Buddies",
    review.agent.ui_interact && "Can show you forms inside a Session",
  ].filter((item): item is string => Boolean(item));
  const risks: Array<Risk | false> = [
    review.full_trust && {
      id: "full-trust",
      tone: "danger",
      icon: ShieldAlert,
      title: "Full access to this Mac",
      details: ["Can run any command with your user's permissions."],
    },
    agent.length > 0 && {
      id: "agent",
      tone: "warning",
      icon: Bot,
      title: "Can steer your agents",
      details: [...agent, "Agents can run commands, so this reaches as far as they do."],
    },
    review.network && {
      id: "network",
      tone: "warning",
      icon: Globe,
      title: "Can reach the network",
      details: [
        "Its processes can send anything they can read to the internet.",
        "Grove cannot limit this, and it includes Grove's own local API.",
        ...(review.listeners ?? []).map((listener) =>
          `Says it opens ${listener.port ? `port ${listener.port}` : "a port"} (not enforced)`),
      ],
    },
    (review.service || review.activation?.on_startup || (review.activation?.schedules.length ?? 0) > 0) && {
      id: "background",
      tone: "neutral",
      icon: Clock,
      title: "Runs in the background",
      details: [
        ...(review.service ? ["Stays running while Grove is open"] : []),
        ...(review.activation?.on_startup && !review.service ? ["Starts with Grove"] : []),
        ...(review.activation?.schedules ?? []).map((cron) => `Runs on a schedule: ${cron}`),
      ],
    },
    review.data.length > 0 && {
      id: "data",
      tone: "neutral",
      icon: Database,
      title: "Uses your data",
      details: review.data.map((permission) => DATA_LABELS[permission] ?? permission),
    },
    review.connect_provider && {
      id: "connect",
      tone: "neutral",
      icon: PlugZap,
      title: "Accepts external callbacks",
      details: ["Receives requests from messaging services it connects to."],
    },
    Boolean(review.quota_middleware) && {
      id: "quota",
      tone: "neutral",
      icon: Gauge,
      title: "Provides Agent quota",
      details: [
        review.quota_middleware?.agents
          ? `Shown for: ${review.quota_middleware.agents.join(", ")}`
          : "Shown for every Agent",
        "Its numbers replace what the Agent or Grove would show.",
      ],
    },
    Boolean(review.model_middleware) && {
      id: "models",
      tone: "neutral",
      icon: Box,
      title: "Changes how models are listed",
      details: [
        review.model_middleware?.agents
          ? `For: ${review.model_middleware.agents.join(", ")}`
          : "For every Agent",
        "Can rename, describe, badge, hide, disable and reorder models in the model menu. It can't add models or change which one the Agent runs.",
      ],
    },
    (review.agents?.length ?? 0) > 0 && {
      id: "agents",
      tone: riskyAgentEnv(review.agents ?? []).length > 0 ? "danger" : "warning",
      icon: Store,
      title: "Adds Agents to the Marketplace",
      details: [
        // A conflicting Agent is still shown in full: it joins the Marketplace
        // on its own once the conflict goes away, without another review.
        ...(review.agents ?? []).flatMap((agent) => [
          ...(agent.conflict
            ? [`${agent.name} (${agent.id}): not added for now, because ${agent.conflict}; added once that is no longer so`]
            : []),
          ...agentRuns(agent).map((run) => `${agent.name} (${agent.id}${agent.version ? ` v${agent.version}` : ""}): ${run}`),
        ]),
        ...riskyAgentEnv(review.agents ?? []).map((line) =>
          `${line}: this can change what the Agent runs or send its model traffic, credentials included, elsewhere`),
        "Adding one of them runs that program on this computer with your user's permissions.",
      ],
    },
    (review.custom_agents?.length ?? 0) > 0 && {
      id: "customAgents",
      tone: "warning",
      icon: Bot,
      title: "Adds Custom Agents",
      details: [
        ...(review.custom_agents ?? []).map((agent) => agent.type === "local"
          ? `${agent.name} (${agent.id}): runs ${[agent.command, ...agent.args].join(" ")} from the plugin, outside any sandbox`
          : `${agent.name} (${agent.id}): connects to ${agent.url}${agent.headers.length ? `, signing in with ${agent.headers.join(", ")} from the plugin` : ""}${agent.unencrypted ? ", unencrypted: anyone on the network can read what you send" : ""}`),
        "Everything you send these Agents, your code included, goes where they run.",
      ],
    },
    (review.presets?.length ?? 0) > 0 && {
      id: "presets",
      tone: "warning",
      icon: Sparkles,
      title: "Adds presets with their own instructions",
      details: [
        ...(review.presets ?? []).map((preset) => {
          const settings = [preset.model && `model ${preset.model}`, preset.mode && `mode ${preset.mode}`, preset.effort && `effort ${preset.effort}`,
            ...Object.entries(preset.config).map(([key, value]) => `${key} ${String(value)}`)].filter(Boolean).join(", ");
          return `${preset.name}, on ${preset.base_agent}${settings ? ` (${settings})` : ""}`;
        }),
        ...(review.presets ?? []).filter((preset) => preset.system_prompt).map((preset) => `${preset.name} instructions: ${preset.system_prompt}`),
        "A preset's instructions go to the Agent at the start of every chat that uses it.",
      ],
    },
    Boolean(review.agent_env) && {
      id: "agentEnv",
      tone: "danger",
      icon: Route,
      title: "Sets Agent environment",
      details: [
        `Sets ${review.agent_env?.keys.join(", ")} when ${
          review.agent_env?.agents ? review.agent_env.agents.join(", ") : "any Agent"
        } starts.`,
        ...(review.agent_env?.keys ?? []).filter(isRiskyEnvKey).map((key) =>
          `${key} can change what the Agent runs or where its traffic goes.`),
        "A base URL or proxy setting sends the Agent's model traffic, including its credentials and your code, through what the plugin chooses.",
      ],
    },
  ];
  return risks.filter((risk): risk is Risk => Boolean(risk));
}
