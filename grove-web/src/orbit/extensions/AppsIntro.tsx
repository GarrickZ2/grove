import { AppWindow, ArrowRight } from "lucide-react";
import { APP_STARTERS, OWN_APP_PROMPT } from "../apps/appStarters";
import { startApp } from "../apps/openApp";
import { Button, EmptyState } from "../ui";

/** No Apps yet: how to get one, with messages to start from. */
export function AppsIntro() {
  return (
    <div className="oex-intro oui-scroll">
      <EmptyState
        icon={AppWindow}
        tone="hue"
        size="lg"
        title="Ask an agent for an app"
        action={<Button variant="primary" onClick={() => startApp(OWN_APP_PROMPT)}>Describe your app</Button>}
      >
        Say what you need in a sentence. The agent builds it and gives you a card to open it. To change it later, just tell the agent.
      </EmptyState>
      <div className="oex-intro-list">
        <p>Or start from one of these. You can edit it before sending.</p>
        {APP_STARTERS.map(({ title, prompt }) => (
          <button key={title} type="button" className="oex-intro-row" onClick={() => startApp(prompt)}>
            <span><b>{title}</b><small>{prompt}</small></span>
            <ArrowRight aria-hidden="true" />
          </button>
        ))}
      </div>
    </div>
  );
}
