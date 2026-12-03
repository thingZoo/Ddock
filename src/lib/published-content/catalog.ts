import type { Course } from "../types";
import type { VideoItem } from "../../data/ddockHome";
import {
  videoChips,
  type ExploreSection,
  type VideoListItem,
} from "../../data/ddockExplore";
export function courseToVideoItem(c: Course): VideoListItem {
  const category =
    videoChips.find((chip) => chip !== "전체" && c.tags.includes(chip)) ??
    "전체";
  return {
    id: c.youtubeId,
    courseId: c.youtubeId,
    title: c.title,
    thumbnail: c.thumbnail,
    duration: c.durationLabel ?? "",
    channelName: c.channel.name,
    channelAvatar: c.channel.avatar,
    likeCount: c.likeLabel ?? "",
    viewCount: c.viewCountLabel ?? "",
    progress: 0,
    category,
  };
}
export type UserCatalog = {
  weekly: VideoItem[];
  popular: VideoItem[];
  sections: ExploreSection[];
  videos: VideoListItem[];
};
export function buildUserCatalog(courses: Course[]): UserCatalog {
  const videos = courses.map(courseToVideoItem);
  const popular = [...videos]
    .sort(
      (a, b) =>
        Number(b.viewCount.replaceAll(",", "")) -
        Number(a.viewCount.replaceAll(",", "")),
    )
    .slice(0, 10);
  return {
    weekly: videos.slice(0, 10),
    popular,
    sections: videos.length
      ? [
          {
            id: "published-videos",
            title: "영상으로 따라하기",
            subtitle: "캐치업과 스크립트로 확인하는 영상 콘텐츠",
            videos,
          },
        ]
      : [],
    videos,
  };
}
