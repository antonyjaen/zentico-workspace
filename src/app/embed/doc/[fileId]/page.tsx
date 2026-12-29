// An office document alone, for framing inside the app (the meeting stage's document card): the
// Docs editor page in its embedded mode, outside the app shell (no rail, no top bar).
import EditDocPage from "@/app/(apps)/docs/edit/[fileId]/page";

export const dynamic = "force-dynamic";

export default async function EmbeddedDocPage({
  params,
  searchParams,
}: {
  params: Promise<{ fileId: string }>;
  searchParams: Promise<{ account?: string }>;
}) {
  const { account } = await searchParams;
  return (
    <div className="flex h-dvh">
      <EditDocPage params={params} searchParams={Promise.resolve({ account, embed: "1" })} />
    </div>
  );
}
