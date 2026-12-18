import { apiClient } from './client';

/** A model as the Agent reported it. */
export interface AgentModelInfo {
  id: string;
  name: string;
  description?: string;
}

export type ModelTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';
/** CSS properties (camelCase) the server kept after checking them. */
export type ModelStyle = Record<string, string>;

export interface ModelBadge {
  text: string;
  tone?: ModelTone;
  style?: ModelStyle;
  title?: string;
}

export interface ModelMeter {
  /** 0 to 1. */
  value: number;
  tone?: ModelTone;
  color?: string;
  label?: string;
}

export interface ModelAnnotation {
  name?: string;
  description?: string;
  hidden?: boolean;
  disabled?: boolean;
  disabled_reason?: string;
  badges?: ModelBadge[];
  meter?: ModelMeter;
  styles?: { row?: ModelStyle; name?: ModelStyle; description?: ModelStyle };
}

/** How a model middleware plugin wants an Agent's model list shown. */
export interface ModelAnnotations {
  plugin_id: string;
  models: Record<string, ModelAnnotation>;
  order?: string[];
  ttl_seconds: number;
}

/**
 * Ask the model middleware plugins about an Agent's model list. `null` when
 * none answers (204) and on any failure: the picker then shows the list as
 * the Agent sent it.
 */
export async function annotateAgentModels(
  agent: string,
  current: string | null,
  models: AgentModelInfo[],
): Promise<ModelAnnotations | null> {
  try {
    const result = await apiClient.post<
      { agent: string; current: string | null; models: AgentModelInfo[] },
      ModelAnnotations | undefined
    >('/api/v1/agent-models/annotate', { agent, current, models });
    return result?.models ? result : null;
  } catch {
    return null;
  }
}
