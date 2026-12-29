// A notification as a Grove server lists it. Lists and changes: api/inbox.ts.

export interface HookEntryResponse {
  task_id: string;
  task_name: string;
  level: string;
  timestamp: string;
  message: string | null;
  project_id: string;
  project_name: string;
  /** null for legacy entries written before hooks tracked chat context. */
  chat_id: string | null;
  /** The Session's title; absent on older servers. */
  chat_title?: string | null;
  /** What produced it; absent for older entries and older servers. */
  kind?: string | null;
}
