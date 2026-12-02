/** The Studio every Grove has from the start (`DEFAULT_STUDIO_PATH` on the server). It can be renamed, not deleted or archived. */
export const DEFAULT_PROJECT_PATH = "studio://~default";

export const isDefaultProject = (project: { path: string }): boolean => project.path === DEFAULT_PROJECT_PATH;
