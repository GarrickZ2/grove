import { createElement, type ComponentType } from "react";
import { Bell, CircleHelp, Clock, MessageSquare, Plug, Puzzle, Sprout, Users } from "lucide-react";
import { agentIconComponent } from "../../../utils/agentIcon";
import { BuddyAvatar } from "../../Buddy/BuddyAvatar";
import type { MessageSender, MessageSenderKind } from "./messageSender";

type SenderIcon = ComponentType<{ size?: number; className?: string }>;

const ICONS: Record<Exclude<MessageSenderKind, "session">, SenderIcon> = {
  reminder: Bell,
  buddy: Sprout,
  group: Users,
  app: Plug,
  automation: Clock,
  plugin: Puzzle,
  im: MessageSquare,
  unknown: CircleHelp,
};

/** Who sent the message below, in one form for every kind of sender. */
export function MessageSenderLine({ sender, sessionIcon }: { sender: MessageSender; sessionIcon?: SenderIcon }) {
  const icon = sender.buddy?.id
    ? <BuddyAvatar id={sender.buddy.id} avatar={sender.buddy.avatar} size={14} />
    : createElement(sender.kind === "session" ? sessionIcon ?? agentIconComponent(sender.agent) : ICONS[sender.kind], { size: 13 });
  return (
    <div className="message-sender">
      {icon}
      <span className="message-sender-name">{sender.name}</span>
      {sender.type && <span>{sender.type}</span>}
    </div>
  );
}
