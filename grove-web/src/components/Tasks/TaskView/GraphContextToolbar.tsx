// The graph toolbar UI is gone (Orbit's GraphInspector replaced it); only its
// agent-option shape is still shared.
export interface AcpAgentOption {
  id: string;
  value: string;
  label: string;
  disabled?: boolean;
  disabledReason?: string;
}
