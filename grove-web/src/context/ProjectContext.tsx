import { createContext, useContext, useState, useEffect, useCallback, useRef } from "react";
import type { ReactNode } from "react";
import type { Project, Task } from "../data/types";
import { readNavigationState } from "../utils/navigationState";
import { getApiBaseUrl } from "../api/client";
import { workspaces } from "./workspaceSnapshots";
import {
  listProjects,
  getProject,
  addProject as apiAddProject,
  createNewProject as apiCreateNewProject,
  cloneProject as apiCloneProject,
  deleteProject as apiDeleteProject,
  renameProject as apiRenameProject,
  archiveProject as apiArchiveProject,
  restoreProject as apiRestoreProject,
  type ProjectListItem,
  type ProjectResponse,
  type TaskResponse,
} from "../api";

interface ProjectContextType {
  selectedProject: Project | null;
  projects: Project[];
  /** ID of the project matching the server's current working directory */
  currentProjectId: string | null;
  selectProject: (project: Project | null) => void;
  addProject: (path: string, name?: string) => Promise<Project>;
  createNewProject: (parentDir: string, name: string, initGit: boolean, projectType?: string) => Promise<Project>;
  cloneProject: (url: string, name?: string) => Promise<Project>;
  deleteProject: (id: string) => Promise<void>;
  renameProject: (id: string, name: string) => Promise<void>;
  archiveProject: (id: string) => Promise<void>;
  restoreProject: (id: string) => Promise<void>;
  refreshProjects: () => Promise<void>;
  refreshSelectedProject: () => Promise<void>;
  /**
   * Directly replace the selected project with a pre-fetched API response.
   * Use this when you have fresh data from an API call and want to avoid an
   * extra `getProject` round-trip. Also refreshes the projects list in the
   * background.
   */
  applySelectedProject: (response: ProjectResponse) => void;
  isLoading: boolean;
  error: string | null;
}

const ProjectContext = createContext<ProjectContextType | undefined>(undefined);

/** Normalize API project_type to the frontend union type. */
function normalizeProjectType(apiType: string | undefined): 'repo' | 'studio' {
  if (apiType === 'studio') return 'studio';
  return 'repo'; // default for undefined, 'repo', and any future types
}

// Convert API TaskResponse to frontend Task type
function convertTask(task: TaskResponse): Task {
  return {
    id: task.id,
    name: task.name,
    branch: task.branch,
    target: task.target,
    status: task.status === "archived" ? "archived" : "active",
    createdAt: new Date(task.created_at),
    updatedAt: new Date(task.updated_at),
    multiplexer: task.multiplexer || "tmux",
    createdBy: task.created_by || "",
    isLocal: task.is_local || false,
  };
}

// Convert API ProjectResponse to frontend Project type
function convertProject(project: ProjectResponse): Project {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    currentBranch: project.current_branch,
    tasks: project.tasks.map(convertTask),
    localTask: project.local_task ? convertTask(project.local_task) : null,
    addedAt: new Date(project.added_at),
    isGitRepo: project.is_git_repo,
    exists: project.exists,
    projectType: normalizeProjectType(project.project_type),
    archived: project.archived,
  };
}

// Convert ProjectListItem to a minimal Project (without full tasks)
function convertProjectListItem(item: ProjectListItem): Project {
  return {
    id: item.id,
    name: item.name,
    path: item.path,
    currentBranch: "", // Will be loaded when selected
    tasks: [], // Will be loaded when selected
    localTask: null, // Will be loaded when selected
    addedAt: new Date(item.added_at),
    taskCount: item.task_count,
    isGitRepo: item.is_git_repo,
    exists: item.exists,
    projectType: normalizeProjectType(item.project_type),
    archived: item.archived,
  };
}


export function ProjectProvider({ children }: { children: ReactNode }) {
  const [server] = useState(getApiBaseUrl);
  const [known] = useState(() => workspaces.get(server));
  const [restoredProjectId] = useState(() => readNavigationState()?.projectId ?? null);
  const [selectedProject, setSelectedProject] = useState<Project | null>(known?.selectedProject ?? null);
  const [projects, setProjects] = useState<Project[]>(known?.projects ?? []);
  const [currentProjectId, setCurrentProjectId] = useState<string | null>(known?.currentProjectId ?? null);
  const [isLoading, setIsLoading] = useState(!known);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!isLoading) workspaces.set(server, { projects, currentProjectId, selectedProject });
  }, [server, isLoading, projects, currentProjectId, selectedProject]);

  // Load projects — only shows full-page loading spinner on the initial load.
  // Subsequent refreshes update data silently to avoid unmounting the current page.
  const initialLoadDone = useRef(!!known);
  const loadProjects = useCallback(async () => {
    const isInitial = !initialLoadDone.current;
    try {
      if (isInitial) setIsLoading(true);
      setError(null);
      const response = await listProjects();
      setProjects(response.projects.map(convertProjectListItem));
      setCurrentProjectId(response.current_project_id);
      if (isInitial) {
        let savedProjectId: string | null = null;
        try { savedProjectId = localStorage.getItem("grove-selected-project"); } catch { /* storage unavailable */ }
        // A reload restores this tab's project before the server's launch directory.
        // A fresh tab still follows the existing startup selection order.
        const candidates = [restoredProjectId, response.current_project_id, savedProjectId, response.projects[0]?.id];
        const projectId = candidates.find(id => id && response.projects.some(project => project.id === id));
        if (projectId) {
          const project = convertProject(await getProject(projectId));
          setSelectedProject(project);
          try { localStorage.setItem("grove-selected-project", project.id); } catch { /* storage unavailable */ }
        }
      }
      initialLoadDone.current = true;
    } catch (err) {
      console.error("Failed to load projects:", err);
      setError("Failed to load projects");
      setProjects([]);
      setCurrentProjectId(null);
    }
    if (isInitial) setIsLoading(false);
  }, [restoredProjectId]);

  // Load full project data when selected
  const loadProjectDetails = useCallback(async (projectId: string) => {
    try {
      const project = await getProject(projectId);
      return convertProject(project);
    } catch (err) {
      console.error("Failed to load project details:", err);
      return null;
    }
  }, []);

  // Initial load. Opened from what was known: refresh it quietly, the open project too.
  useEffect(() => {
    void (async () => {
      const shown = known?.selectedProject?.id;
      const [, fresh] = await Promise.all([loadProjects(), shown ? loadProjectDetails(shown) : null]);
      if (fresh) setSelectedProject((current) => (current?.id === fresh.id ? fresh : current));
    })();
  }, [loadProjects, loadProjectDetails, known]);

  // Track selectedProject in a ref so the auto-select effect can read it
  // without re-triggering when it changes (which would cause a loop).
  const selectedProjectRef = useRef(selectedProject);
  useEffect(() => {
    selectedProjectRef.current = selectedProject;
  });

  // Auto-select project after projects are loaded
  // Priority: currentProjectId (from server cwd) > savedProjectId > first project
  // Only runs when no project is currently selected.
  useEffect(() => {
    if (isLoading || projects.length === 0 || selectedProjectRef.current) return;

    // Priority 1: If server is running in a registered project directory, select it
    if (currentProjectId) {
      const found = projects.find((p) => p.id === currentProjectId);
      if (found) {
        loadProjectDetails(found.id).then((fullProject) => {
          if (fullProject) {
            setSelectedProject(fullProject);
            localStorage.setItem("grove-selected-project", fullProject.id);
          }
        });
        return;
      }
    }

    // Priority 2: Use saved project from localStorage
    const savedProjectId = localStorage.getItem("grove-selected-project");
    if (savedProjectId) {
      const found = projects.find((p) => p.id === savedProjectId);
      if (found) {
        loadProjectDetails(found.id).then((fullProject) => {
          if (fullProject) {
            setSelectedProject(fullProject);
          }
        });
        return;
      }
    }

    // Priority 3: Default to first project
    if (projects.length > 0) {
      loadProjectDetails(projects[0].id).then((fullProject) => {
        if (fullProject) {
          setSelectedProject(fullProject);
          localStorage.setItem("grove-selected-project", fullProject.id);
        }
      });
    }
  }, [isLoading, projects, currentProjectId, loadProjectDetails]);

  const selectProject = useCallback(
    (project: Project | null) => {
      if (project) {
        // Set basic project info immediately for instant navigation
        setSelectedProject(project);
        localStorage.setItem("grove-selected-project", project.id);
        // Load full project details in background
        loadProjectDetails(project.id).then((fullProject) => {
          if (fullProject) {
            setSelectedProject(fullProject);
          }
        });
      } else {
        setSelectedProject(null);
        localStorage.removeItem("grove-selected-project");
      }
    },
    [loadProjectDetails]
  );

  const addProject = useCallback(
    async (path: string, name?: string): Promise<Project> => {
      const response = await apiAddProject(path, name);
      const newProject = convertProject(response);
      await loadProjects(); // Refresh the list
      return newProject;
    },
    [loadProjects]
  );

  const createNewProject = useCallback(
    async (parentDir: string, name: string, initGit: boolean, projectType?: string): Promise<Project> => {
      const response = await apiCreateNewProject(parentDir, name, initGit, projectType);
      const newProject = convertProject(response);
      await loadProjects();
      return newProject;
    },
    [loadProjects]
  );

  const cloneProject = useCallback(
    async (url: string, name?: string): Promise<Project> => {
      const response = await apiCloneProject(url, name);
      const newProject = convertProject(response);
      await loadProjects();
      return newProject;
    },
    [loadProjects]
  );

  const deleteProject = useCallback(
    async (id: string): Promise<void> => {
      await apiDeleteProject(id);

      // If deleted project was selected, clear selection
      if (selectedProject?.id === id) {
        setSelectedProject(null);
        localStorage.removeItem("grove-selected-project");
      }

      await loadProjects(); // Refresh the list
    },
    [selectedProject, loadProjects]
  );

  const refreshProjects = useCallback(async () => {
    await loadProjects();
  }, [loadProjects]);

  const applySelectedProject = useCallback(
    (response: ProjectResponse) => {
      setSelectedProject(convertProject(response));
      void loadProjects();
    },
    [loadProjects],
  );

  const refreshSelectedProject = useCallback(async () => {
    if (selectedProject) {
      const [fullProject] = await Promise.all([
        loadProjectDetails(selectedProject.id),
        loadProjects(),
      ]);
      if (fullProject) {
        setSelectedProject(fullProject);
      }
    }
  }, [selectedProject, loadProjectDetails, loadProjects]);

  const renameProject = useCallback(
    async (id: string, name: string): Promise<void> => {
      await apiRenameProject(id, name);
      // Always refresh the project list so the cards show the new
      // name. If the renamed project is the currently selected one,
      // also refresh its detail view (refreshSelectedProject loads
      // both list + selected in parallel, so don't double-load it).
      if (selectedProject?.id === id) {
        await refreshSelectedProject();
      } else {
        await loadProjects();
      }
    },
    [selectedProject, refreshSelectedProject, loadProjects]
  );

  const archiveProject = useCallback(
    async (id: string): Promise<void> => {
      await apiArchiveProject(id);
      if (selectedProject?.id === id) {
        setSelectedProject(null);
        localStorage.removeItem("grove-selected-project");
      }
      await loadProjects();
    },
    [selectedProject, loadProjects],
  );

  const restoreProject = useCallback(
    async (id: string): Promise<void> => {
      await apiRestoreProject(id);
      await loadProjects();
    },
    [loadProjects],
  );

  return (
    <ProjectContext.Provider
      value={{
        selectedProject,
        projects,
        currentProjectId,
        selectProject,
        addProject,
        createNewProject,
        cloneProject,
        applySelectedProject,
        deleteProject,
        renameProject,
        archiveProject,
        restoreProject,
        refreshProjects,
        refreshSelectedProject,
        isLoading,
        error,
      }}
    >
      {children}
    </ProjectContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useProject() {
  const context = useContext(ProjectContext);
  if (!context) {
    throw new Error("useProject must be used within ProjectProvider");
  }
  return context;
}
