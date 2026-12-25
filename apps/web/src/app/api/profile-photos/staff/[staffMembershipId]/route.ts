import { handlePhotoRoute } from "../../photo-route";

export async function GET(request: Request, context: { params: Promise<{ staffMembershipId: string }> }) {
  return handlePhotoRoute(request, "staff", (await context.params).staffMembershipId);
}
