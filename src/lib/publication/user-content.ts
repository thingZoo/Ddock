import "server-only";
import { allCourses } from "../../data/course";
import { loadAllPublishedContent } from "../published-content/loader";
import {
  publishedContentToCourse,
  resolveUserCourses,
} from "../published-content/adapter";
import { cloudConfigured, readCatalog, type CatalogRecord } from "./cloud";
import type { Course } from "../types";
import type { Manifest } from "./protocol";

export function courseForManifest(m: Manifest): Course {
  const legacy = allCourses.find((c) => c.youtubeId === m.video_id);
  const course = publishedContentToCourse(m.content, legacy);
  const resolve = (logical: string) => {
    const a = m.assets.find(
      (a) => a.kind === "image" && a.logical_path === logical,
    );
    return a
      ? `/api/content-assets/${encodeURIComponent(m.video_id)}/${m.revision_id}/${a.id}`
      : undefined;
  };
  const imageParts = m.content.catchup_parts;
  course.id = m.video_id;
  course.progressScope = `${m.video_id}:${m.revision_id}`;
  course.parts = course.parts.map((part, i) => ({
    ...part,
    thumbnail:
      resolve(imageParts[i].thumbnail?.relative_path ?? "") ?? part.thumbnail,
  }));
  course.thumbnail = course.parts[0]?.thumbnail ?? course.thumbnail;
  return course;
}
export function mergeUserCourses(records: CatalogRecord[]): Course[] {
  const registered = new Set(records.map((r) => r.video_id));
  const legacy = resolveUserCourses(allCourses, loadAllPublishedContent())
    .filter((c) => !registered.has(c.youtubeId))
    .map((c) => ({ ...c, id: c.youtubeId }));
  // A tombstone always wins over repository fallback. No unpublish resurrection.
  return [
    ...records
      .filter((r) => r.state === "published" && r.manifest)
      .map((r) => courseForManifest(r.manifest!)),
    ...legacy,
  ];
}
export async function userCourses() {
  // Missing setup retains baseline content. Configured cloud failures surface as errors,
  // rather than returning stale fallback that could republish retracted content.
  return mergeUserCourses(cloudConfigured() ? await readCatalog() : []);
}
export async function userCourse(id: string) {
  const video = allCourses.find((c) => c.id === id)?.youtubeId ?? id;
  return (await userCourses()).find((c) => c.youtubeId === video);
}
