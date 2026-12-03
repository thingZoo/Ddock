import { userCourses } from "@/lib/publication/user-content";
import { buildUserCatalog } from "@/lib/published-content/catalog";
import { errorResponse } from "@/lib/publication/protocol";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    return Response.json(buildUserCatalog(await userCourses()), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
