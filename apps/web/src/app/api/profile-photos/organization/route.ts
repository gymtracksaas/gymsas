import { handlePhotoRoute } from "../photo-route";

export async function GET(request: Request) {
  return handlePhotoRoute(request, "organization");
}

export async function PUT(request: Request) {
  return handlePhotoRoute(request, "organization");
}

export async function DELETE(request: Request) {
  return handlePhotoRoute(request, "organization");
}
