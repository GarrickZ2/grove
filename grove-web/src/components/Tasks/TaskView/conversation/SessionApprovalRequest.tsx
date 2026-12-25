import { useEffect, useMemo, useState } from "react";
import { decideApproval, getPendingApprovals, type Capability, type PendingApproval } from "../../../../api/browser";
import { AppReleaseCard } from "../../../../orbit/apps/AppRelease";
import { OrbitPermissionRequest, type OrbitPermission } from "./OrbitPermissionCard";

const POLL_MS = 1500;

const OPTIONS: OrbitPermission["options"] = [
  { option_id: "allow", name: "Allow", kind: "allow_once" },
  { option_id: "decline", name: "Decline", kind: "reject_once" },
];

const REQUESTS: Record<Exclude<Capability, "app_create" | "app_release">, OrbitPermission> = {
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

/** Null for a release, which has a card of its own. */
function requestCard(request: PendingApproval): OrbitPermission | null {
  switch (request.capability) {
    case "app_create":
      return {
        id: `app-create:${request.subject}`,
        description: `Create the app ${request.appName ?? "it asks for"}?`,
        detail: "The agent builds it, and it keeps its own data. Only you can use it until you release it.",
        options: OPTIONS,
      };
    case "app_release":
      return null;
    default:
      return REQUESTS[request.capability];
  }
}

/** What a pending request is, so an answered card never stands in for the next one. */
const requestKey = (request: PendingApproval) =>
  JSON.stringify([request.capability, request.subject, request.release?.version]);

/** What this chat Session waits for the user to allow, asked in its own chat. */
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
  if (request?.release) {
    const answered = () => setPending((current) => current.filter((item) => item !== request && requestKey(item) !== key));
    return (
      <div className="oc-ask">
        <AppReleaseCard key={key} id={request.subject ?? ""} name={request.appName ?? "this app"} release={request.release} onAnswered={answered} />
      </div>
    );
  }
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
