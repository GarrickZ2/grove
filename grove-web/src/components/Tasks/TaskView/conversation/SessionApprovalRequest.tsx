import { useEffect, useMemo, useState } from "react";
import { decideApproval, getPendingApprovals, type Capability, type PendingApproval } from "../../../../api/browser";
import { accessText } from "../../../../orbit/apps/accessText";
import { OrbitPermissionRequest, type OrbitPermission } from "./OrbitPermissionCard";

const POLL_MS = 1500;

const OPTIONS: OrbitPermission["options"] = [
  { option_id: "allow", name: "Allow", kind: "allow_once" },
  { option_id: "decline", name: "Decline", kind: "reject_once" },
];

const REQUESTS: Record<Exclude<Capability, "app_data" | "app_access">, OrbitPermission> = {
  personal_browser: {
    id: "personal-browser-approval",
    description: "Use your browser?",
    detail: "For this session, the agent could open any site with your logins and act as you there.",
    options: OPTIONS,
  },
  computer: {
    id: "computer-approval",
    description: "Use your computer?",
    detail: "For this session, the agent could see your screen and operate any app on this computer, as you can.",
    options: OPTIONS,
  },
};

function requestCard(request: PendingApproval): OrbitPermission {
  const app = request.appName ?? "this app";
  switch (request.capability) {
    case "app_data":
      return {
        id: `app-data:${request.subject}`,
        description: `Use the data in ${app}?`,
        detail: "For this session, the agent could read, add, change and remove what is stored in this app.",
        options: OPTIONS,
      };
    case "app_access":
      return {
        id: `app-access:${request.subject}`,
        description: `Allow ${app} to use this?`,
        detail: request.access?.map(accessText).join("\n"),
        options: OPTIONS,
      };
    default:
      return REQUESTS[request.capability];
  }
}

/** What a pending request is, so an answered card never stands in for the next one. */
const requestKey = (request: PendingApproval) =>
  JSON.stringify([request.capability, request.subject, request.access?.map(({ name, value }) => [name, value])]);

/** This chat Session waiting to use the user's browser or computer, asked in its own chat. */
export function SessionApprovalRequest({ projectId, taskId, chatId }: { projectId: string; taskId: string; chatId: string | null }) {
  const [pending, setPending] = useState<PendingApproval[]>([]);

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void getPendingApprovals(projectId, taskId)
        .then((next) => { if (alive) setPending(next); })
        .catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [projectId, taskId]);

  const request = pending.find((item) => item.chatId === chatId);
  const key = request && requestKey(request);
  // Polling returns new objects; the card must keep its identity to stay answered.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const message = useMemo(() => (request ? requestCard(request) : null), [key]);
  if (!request || !message) return null;
  return (
    <div className="oc-ask">
      <OrbitPermissionRequest
        key={key}
        message={message}
        onRespond={(optionId) => {
          void decideApproval(projectId, taskId, { ...request, allow: optionId === "allow" })
            .then(setPending)
            .catch(() => {});
        }}
      />
    </div>
  );
}
