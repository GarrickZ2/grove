import { OrbitWelcome } from "../../orbit/firstrun/OrbitWelcome";

/** How the first project is added; maps onto AddProjectDialog's mode and tab. */
export type WelcomeAction = "existing" | "git" | "new" | "studio";

/** First page when Grove has no projects. */
export function WelcomePage({ onAction }: { onAction: (action: WelcomeAction) => void }) {
  return <OrbitWelcome onAction={onAction} />;
}
