"use server";
import { submitFirstSite } from "@/lib/api/first-site";
export async function createFirstSiteAction(formData: FormData) {
  return submitFirstSite(formData.get("name"), formData.get("timezone"));
}
