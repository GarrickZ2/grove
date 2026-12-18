import type { ReactNode } from "react";
import { OrbitSplash } from "../../orbit/firstrun/OrbitAuthScreens";
import { isIosClient } from "../../utils/platform";
import { IosSplash } from "../../ios/IosSplash";
import "./grove-splash.css";

/** Full-screen loading state shared by the auth gate and the app shell. */
export function GroveSplash({ label, children }: { label: string; children?: ReactNode }) {
  // The iOS app keeps one loading screen from launch to the workspace.
  if (isIosClient) return <IosSplash />;
  return <div className="grove-splash__reveal"><OrbitSplash label={label}>{children}</OrbitSplash></div>;
}
