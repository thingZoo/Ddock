import { notFound } from "next/navigation";
import { VideoDetail } from "@/components/VideoDetail";
import { userCourse } from "@/lib/publication/user-content";
export const dynamic="force-dynamic";

export default async function VideoDetailPage({
  params,
}: {
  params: Promise<{ courseId: string }>;
}) {
  const { courseId } = await params;
  const course = await userCourse(courseId);
  if (!course) notFound();
  return <VideoDetail course={course} />;
}
