/** What the backend's own routes answer (backend/src/main.ts): written once, for the backend and the frontend. */

/** `GET /api/project-stats` */
export interface ProjectStats {
  /** How many projects I own. */
  projectCount: number;
}

/** `GET /api/projects/:id` */
export interface ProjectSummary {
  id: string;
  name: string;
}
