// Automations API client.
//
// REST surface mirrors src/api/handlers/automations.rs. Field shape matches
// AutomationDto / AutomationRun on the Rust side. `task_template` /
// `session_template` are optional and only populated when the corresponding
// _mode is "new".

import { apiClient, apiAt } from './client';
import type { AgentConfigSelection } from './agentConfig';

export type { AgentConfigSelection, ConfigOptionValue } from './agentConfig';

export type TargetMode = 'new' | 'existing';

export interface TaskTemplate {
  name: string;
  target?: string;
  notes?: string;
}

export interface SessionTemplate {
  agent: string;
  title?: string;
}

/// Optional bounds on `schedule_cron`. `run_once_at` makes the schedule
/// one-shot (cron ignored); `starts_at` / `ends_at` bound a recurring cron.
/// All unix seconds. Mirrors `cron_util::ScheduleWindow`.
export interface ScheduleWindow {
  run_once_at?: number;
  starts_at?: number;
  ends_at?: number;
}

export interface Automation extends ScheduleWindow {
  id: string;
  project: string;
  name: string;
  enabled: boolean;
  handler_key: string;
  agent_config: AgentConfigSelection;
  task_mode: TargetMode;
  task_id?: string;
  task_template?: TaskTemplate;
  session_mode: TargetMode | "buddy_active";
  chat_id?: string;
  session_template?: SessionTemplate;
  prompt: string;
  schedule_cron: string;
  event_triggers?: string[];
  last_run_at?: number;
  last_run_status?: string;
  last_run_error?: string;
  next_run_at?: number;
  created_at: number;
  updated_at: number;
}

export interface AutomationRun {
  id: string;
  automation_id: string;
  trigger_kind: string;            // 'cron' | 'manual'
  trigger_payload?: unknown;
  prompt_snapshot: string;
  agent_snapshot?: string;
  agent_config_snapshot: AgentConfigSelection;
  input: Record<string, unknown>;
  execution_scope: string;
  resolved_task_id?: string;
  resolved_chat_id?: string;
  // Three-stage timeline
  triggered_at: number;
  queued_at?: number;
  started_at?: number;
  completed_at?: number;
  // Result
  status: string;                  // queued/running=In Progress | waiting | failed | success=Completed | cancelled
  phase?: string;                  // 'resolve_task' | 'resolve_session' | 'spawn_acp' | 'queue' | 'agent_run'
  error?: string;
  agent_response?: string;         // last_assistant_text truncated to 16KB; absent when agent ran tools only
  result?: Record<string, unknown>;
}

export interface AutomationUpsert extends ScheduleWindow {
  name: string;
  enabled: boolean;
  agent_config: AgentConfigSelection;
  task_mode: TargetMode;
  task_id?: string;
  task_template?: TaskTemplate;
  session_mode: TargetMode | "buddy_active";
  chat_id?: string;
  session_template?: SessionTemplate;
  prompt: string;
  schedule_cron: string;
  event_triggers?: string[];
}

export interface TriggerResult {
  run_id: string;
  status: string; // Run status; 'failed' is only a request error before a Run exists
  error?: string;
  resolved_task_id?: string;
  resolved_chat_id?: string;
}

interface ListResponse { automations: Automation[]; }
interface RunsResponse { runs: AutomationRun[]; }

export async function listAutomations(projectId: string, at?: string | null): Promise<Automation[]> {
  const data = await apiAt(at).get<ListResponse>(`/api/v1/projects/${projectId}/automations`);
  return data.automations;
}

export async function createAutomation(projectId: string, input: AutomationUpsert, at?: string | null): Promise<Automation> {
  return apiAt(at).post<AutomationUpsert, Automation>(
    `/api/v1/projects/${projectId}/automations`,
    input,
  );
}

export async function updateAutomation(projectId: string, id: string, input: AutomationUpsert, at?: string | null): Promise<Automation> {
  return apiAt(at).put<AutomationUpsert, Automation>(
    `/api/v1/projects/${projectId}/automations/${id}`,
    input,
  );
}

export async function deleteAutomation(projectId: string, id: string, at?: string | null): Promise<void> {
  await apiAt(at).delete<void>(`/api/v1/projects/${projectId}/automations/${id}`);
}

export async function triggerAutomation(projectId: string, id: string, at?: string | null): Promise<TriggerResult> {
  return apiAt(at).post<undefined, TriggerResult>(
    `/api/v1/projects/${projectId}/automations/${id}/trigger`,
  );
}

export async function listAutomationRuns(projectId: string, id: string): Promise<AutomationRun[]> {
  const data = await apiClient.get<RunsResponse>(
    `/api/v1/projects/${projectId}/automations/${id}/runs`,
  );
  return data.runs;
}

export interface CancelRunResult {
  status: string;       // 'cancelled' | 'noop'
  message?: string;
}

/// Cancel an in-flight or queued automation run. Backend decides whether to
/// dequeue (status=queued) or send ACP Cancel (status=running) based on
/// where in the pipeline the run currently sits.
export async function cancelAutomationRun(
  projectId: string,
  automationId: string,
  runId: string,
): Promise<CancelRunResult> {
  return apiClient.post<undefined, CancelRunResult>(
    `/api/v1/projects/${projectId}/automations/${automationId}/runs/${runId}/cancel`,
  );
}

export async function finishAutomationRun(
  projectId: string,
  automationId: string,
  runId: string,
): Promise<{ status: string }> {
  return apiClient.post<undefined, { status: string }>(
    `/api/v1/projects/${projectId}/automations/${automationId}/runs/${runId}/finish`,
  );
}
