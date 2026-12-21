export interface GitHubRepoSummary {
  id: number;
  fullName: string;
  name: string;
  description: string | null;
  private: boolean;
  defaultBranch: string;
  updatedAt: string;
  htmlUrl: string;
  cloneUrl: string;
  /** A read-only collaborator must not connect a repo and then open branches through the App token. */
  canPush: boolean;
  installationId?: number;
}
