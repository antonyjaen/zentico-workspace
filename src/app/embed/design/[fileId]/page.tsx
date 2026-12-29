// A design alone, for framing inside the app (the meeting stage): the design editor page in its
// embedded mode, outside the app shell.
import DesignPage from "@/app/(apps)/docs/design/[fileId]/page";

export const dynamic = "force-dynamic";

export default async function EmbeddedDesignPage({
  params,
  searchParams,
}: {
  params: Promise<{ fileId: string }>;
  searchParams: Promise<{ account?: string }>;
}) {
  const { account } = await searchParams;
  return (
    <div className="flex h-dvh">
      <DesignPage params={params} searchParams={Promise.resolve({ account, embed: "1" })} />
    </div>
  );
}
