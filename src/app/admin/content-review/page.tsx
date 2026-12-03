import { cookies } from "next/headers";

import { AdminAccessGate } from "@/components/admin-content-review/AdminAccessGate";
import { AdminContentReview } from "@/components/admin-content-review/AdminContentReview";
import {
  ADMIN_SESSION_COOKIE,
  adminAccessSetupRequired,
  verifyAdminSessionToken,
} from "@/lib/admin-content-review/server-auth";

export default async function AdminContentReviewPage() {
  const cookieStore = await cookies();
  const initialAuthenticated = verifyAdminSessionToken(
    cookieStore.get(ADMIN_SESSION_COOKIE)?.value,
  );
  return (
    <AdminAccessGate
      initialAuthenticated={initialAuthenticated}
      setupRequired={adminAccessSetupRequired()}
    >
      <AdminContentReview />
    </AdminAccessGate>
  );
}
