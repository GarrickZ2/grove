import { lazyPart } from "./utils/lazyPart";

/* The main window's pages and larger dialogs. Other windows must not import this file: it leads to all of them. */

export const OrbitDashboardPage = lazyPart(() => import("./orbit/dashboard/OrbitDashboardPage").then((m) => m.OrbitDashboardPage));
export const OrbitProjectsPage = lazyPart(() => import("./orbit/projects/OrbitProjectsPage").then((m) => m.OrbitProjectsPage));
export const OrbitStudioPage = lazyPart(() => import("./orbit/studio/OrbitStudioPage").then((m) => m.OrbitStudioPage));
export const OrbitAutomationPage = lazyPart(() => import("./orbit/automation/OrbitAutomationPage").then((m) => m.OrbitAutomationPage));
export const OrbitMemoryPage = lazyPart(() => import("./orbit/memory/OrbitMemoryPage").then((m) => m.OrbitMemoryPage));
export const OrbitExtensionsPage = lazyPart(() => import("./orbit/extensions/OrbitExtensionsPage").then((m) => m.OrbitExtensionsPage));
export const OrbitStatisticsPage = lazyPart(() => import("./orbit/statistics/OrbitStatisticsPage").then((m) => m.OrbitStatisticsPage));
export const OrbitSettingsPage = lazyPart(() => import("./orbit/settings/OrbitSettingsPage").then((m) => m.OrbitSettingsPage));
export const SharedTaskPage = lazyPart(() => import("./components/Share/SharedTaskPage").then((m) => m.SharedTaskPage));
export const PublicSharePage = lazyPart(() => import("./components/Share/PublicSharePage").then((m) => m.PublicSharePage));
export const ConnectDialog = lazyPart(() => import("./components/Config/ConnectSettings").then((m) => m.ConnectDialog), true);
export const MemoryPage = lazyPart(() => import("./components/Memory/MemoryPage").then((m) => m.MemoryPage));
export const RoutineDialog = lazyPart(() => import("./components/Buddy/BuddySidePanel/RoutineDialog").then((m) => m.RoutineDialog), true);
