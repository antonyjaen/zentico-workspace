// The widget pages moved from /dashboard/<id> to /widgets/<id>; old links and bookmarks follow.
import { redirect } from "next/navigation";

export default async function MovedWidgetPage({ params }: { params: Promise<{ page: string }> }) {
  redirect(`/widgets/${encodeURIComponent((await params).page)}`);
}
