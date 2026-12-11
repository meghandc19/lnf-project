import { requireCanBrowse } from "@/lib/auth/guards";
import SiteFooterClient from "./SiteFooterClient";

export default async function SiteFooter() {
  let signedIn = false;
  try {
    await requireCanBrowse();
    signedIn = true;
  } catch {
    // Keep public footer links available without an allowed session.
  }

  return <SiteFooterClient signedIn={signedIn} />;
}
