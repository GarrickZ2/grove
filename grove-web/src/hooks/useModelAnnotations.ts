import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { annotateAgentModels, type AgentModelInfo, type ModelAnnotations } from '../api/agentModels';

/**
 * Model middleware answers for the active Agent's model list.
 *
 * Asks once whenever the Agent or its model list changes (only when
 * `enabled`, i.e. the session is ready), and again every `ttl_seconds` while
 * the picker is shown (`setShown(true)`) so live numbers like load stay
 * current. Returns `null` until a plugin answers, or when none does.
 */
export function useModelAnnotations(
  agent: string | null,
  current: string,
  options: Array<{ value: string; label: string; description?: string | null }>,
  enabled: boolean,
): { annotations: ModelAnnotations | null; setShown: (shown: boolean) => void } {
  const models = useMemo<AgentModelInfo[]>(
    () => options.map((option) => ({ id: option.value, name: option.label, ...(option.description ? { description: option.description } : {}) })),
    [options],
  );
  const key = agent && enabled && models.length > 0 ? JSON.stringify([agent, models]) : null;
  const [answer, setAnswer] = useState<{ key: string; value: ModelAnnotations | null } | null>(null);
  const [shown, setShown] = useState(false);
  const currentRef = useRef(current);
  useEffect(() => {
    currentRef.current = current;
  }, [current]);
  const requestRef = useRef(0);

  const load = useCallback(async (forKey: string, forAgent: string, forModels: AgentModelInfo[]) => {
    requestRef.current += 1;
    const request = requestRef.current;
    const value = await annotateAgentModels(forAgent, currentRef.current || null, forModels);
    if (request !== requestRef.current) return; // a newer request superseded this one
    setAnswer({ key: forKey, value });
  }, []);

  useEffect(() => {
    if (!key || !agent) return;
    void load(key, agent, models);
  }, [key, agent, models, load]);

  const ttl = answer?.key === key ? answer.value?.ttl_seconds : undefined;
  useEffect(() => {
    if (!shown || !key || !agent) return;
    // Opening the picker asks again (the server answers from its cache while
    // fresh), then keeps the numbers current while it stays open.
    void load(key, agent, models);
    const timer = window.setInterval(() => void load(key, agent, models), Math.max(1, ttl ?? 60) * 1000);
    return () => window.clearInterval(timer);
  }, [shown, key, agent, models, ttl, load]);

  return { annotations: answer && answer.key === key ? answer.value : null, setShown };
}
