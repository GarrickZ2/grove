import { useInPanelShell } from '../../orbit/ui/panelSlots';

/**
 * Review renders its Orbit presentation only inside an Orbit workspace panel
 * (PanelShell owns the header there). Everywhere else — the standalone
 * /review page — it keeps the legacy chrome.
 */
export function useOrbitReview(): boolean {
  return useInPanelShell();
}
