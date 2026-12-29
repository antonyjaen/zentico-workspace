import { getTranslations } from "next-intl/server";
import { DesignEditor } from "./DesignEditor";
import { Notice } from "../../ui";
import { editorBack } from "../../shared";
import { editorUrl, isDesignName } from "@/lib/design";
import { getNode, ID, resolveAccount } from "@/lib/drive";
import { env } from "@/lib/env";

export const dynamic = "force-dynamic";

/** A design (.fig) in OpenPencil, framed from its own origin; `account` opens one shared with the user. */
export default async function DesignPage({
  params,
  searchParams,
}: {
  params: Promise<{ fileId: string }>;
  searchParams: Promise<{ from?: string; account?: string; embed?: string }>;
}) {
  const { fileId } = await params;
  const { from, account, embed } = await searchParams;
  const t = await getTranslations("docs");
  const to = editorBack(from);
  const back = { href: to.href, label: t(to.label) };
  const embedded = embed === "1";
  const shell = (body: React.ReactNode) => <main className="sheet flex min-w-0 flex-1 flex-col">{body}</main>;

  const origin = editorUrl();
  if (!origin) return shell(<Notice title={t("designNotConfigured")} hint={t("designNotConfiguredHint")} />);
  if (!ID.test(fileId) || (account && !ID.test(account))) return shell(<Notice title={t("notFound")} />);
  const acc = await resolveAccount(account || null).catch(() => null);
  const node = acc ? await getNode(fileId, acc.id).catch(() => null) : null;
  if (!acc || !node || node.isFolder || !isDesignName(node.name)) return shell(<Notice title={t("notFound")} />);

  return (
    <DesignEditor
      file={{ id: node.id, name: node.name, accountId: acc.isPrimary ? null : acc.id, canEdit: node.rights.mayModifyContent }}
      editorOrigin={origin}
      embedder={new URL(env.appUrl).origin}
      back={back}
      embedded={embedded}
    />
  );
}
