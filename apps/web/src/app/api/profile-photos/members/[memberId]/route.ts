import { handlePhotoRoute } from "../../photo-route";

type Context = { params: Promise<{ memberId: string }> };

export async function GET(request: Request, context: Context) {
  return handlePhotoRoute(request, "members", (await context.params).memberId);
}

export async function PUT(request: Request, context: Context) {
  return handlePhotoRoute(request, "members", (await context.params).memberId);
}

export async function DELETE(request: Request, context: Context) {
  return handlePhotoRoute(request, "members", (await context.params).memberId);
}
