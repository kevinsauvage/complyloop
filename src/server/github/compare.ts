import "server-only";

import { createOctokit, parseOwnerRepo } from "./github";

export interface ChangedPath {
  filePath: string;
  removed: boolean;
}

/** GitHub lists at most 300 files, all on the first page: reaching the cap may mean truncation. */
const COMPARE_FILE_LIMIT = 300;

/** `null` means "scan the whole tree", never "nothing changed". */
export async function compareCommitFiles(options: {
  fullName: string;
  accessToken: string;
  base: string;
  head: string;
}): Promise<ChangedPath[] | null> {
  const { owner, repo } = parseOwnerRepo(options.fullName);
  const octokit = createOctokit(options.accessToken);
  try {
    const { data } = await octokit.rest.repos.compareCommitsWithBasehead({
      owner,
      repo,
      basehead: `${options.base}...${options.head}`,
      per_page: 1,
    });
    // When `base` is not an ancestor, files only the old commit touched would be missed.
    if (data.status !== "ahead" && data.status !== "identical") return null;
    const files = data.files;
    if (files === undefined || files.length >= COMPARE_FILE_LIMIT) return null;
    const changed: ChangedPath[] = [];
    for (const file of files) {
      if (file.status === "removed") {
        changed.push({ filePath: file.filename, removed: true });
      } else if (file.status === "renamed") {
        // Findings on the old path must be invalidated; the new path is what the scan reads.
        if (file.previous_filename) {
          changed.push({ filePath: file.previous_filename, removed: true });
        }
        changed.push({ filePath: file.filename, removed: false });
      } else {
        changed.push({ filePath: file.filename, removed: false });
      }
    }
    return changed;
  } catch {
    return null;
  }
}
