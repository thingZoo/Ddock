import type { ReviewDraft } from "../admin-content-review/types";
export type WorkspaceMode = "local" | "cloud" | "demo";
export type SourceFile = {
  id: string;
  logical_path: string;
  sha256: string;
  size: number;
  content_type: "application/json" | "image/jpeg" | "application/zip";
};
export type SourceBundle = {
  id: string;
  video_id: string;
  run_id: string;
  files: SourceFile[];
  candidates: { part_id: string; file_id: string; seconds: number; utterance_id: string | null }[];
};
export type SavedDraft = {
  video_id: string;
  bundle_id: string;
  version: number;
  draft: ReviewDraft;
  updated_at: string;
};
export type DraftListItem = Pick<SavedDraft,"video_id"|"bundle_id"|"version"|"updated_at"> & {title: string};
