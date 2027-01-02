/**
 * Fuzzy project-file search, powered by Fuse.js (krisk/Fuse, Apache-2.0).
 *
 * Paths are ranked with fuzzy matching (typos and partial segments still
 * find files, e.g. "dashbord" → dashboard-view.tsx); files whose *content*
 * contains the query are appended after path matches in their original
 * order. Pass `contentOf` returning null for files whose content should
 * not be searched (binary files).
 */
import Fuse from "fuse.js";

export function fuzzyFileSearch<T extends { path: string }>(
  files: T[],
  query: string,
  contentOf?: (file: T) => string | null,
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return files;

  const fuse = new Fuse(files, {
    keys: [{ name: "path", weight: 2 }],
    threshold: 0.45,
    ignoreLocation: true,
  });
  const ranked = fuse.search(needle).map((result) => result.item);
  if (!contentOf) return ranked;

  const seen = new Set<T>(ranked);
  const contentHits = files.filter((file) => {
    if (seen.has(file)) return false;
    const content = contentOf(file);
    return content !== null && content.toLowerCase().includes(needle);
  });
  return [...ranked, ...contentHits];
}
