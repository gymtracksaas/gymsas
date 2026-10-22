import { redirect } from "next/navigation";

/** Old bookmarks retain pending-token recovery; acquisition starts at Book a Demo. */
export default function SignupPage() {
  redirect("/invite/account");
}
