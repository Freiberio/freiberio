/**
 * @file Serve Account access in Settings or on its own for signed-in users
 * whose workspace is locked. See docs/authentication.md.
 */

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { safeReturnPath, workspacePaths } from "@/lib/routes";
import { authMailConfigured } from "@/lib/auth-mail";
import { AccountAccess } from "@/components/account-access";
import { EncryptionGate } from "@/components/encryption-gate";
import { WorkspaceApp } from "@/components/workspace-app";

export const dynamic = "force-dynamic";

/**
 * Redirect anonymous requests. Supply AccountAccess with credential presence and
 * passkey metadata, keeping password hashes and credential material on the server.
 */
export default async function AccountPage({ searchParams }: {
  searchParams: Promise<{ next?: string | string[]; error?: string }>;
}) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/signin?next=%2Faccount");
  const query = await searchParams;
  const user = await db.user.findUniqueOrThrow({
    where: { id: session.user.id },
    select: {
      email: true, emailVerified: true,
      passkeys: { orderBy: { createdAt: "asc" }, select: { id: true, name: true, createdAt: true } },
    },
  });
  const hasPassword = await db.account.count({where: {userId: session.user.id, providerId: "credential", password: {not: null}}}) > 0;
  const next = safeReturnPath(query.next);
  const access = {
    email: user.email,
    verified: user.emailVerified,
    passkeys: user.passkeys.map(p => ({ ...p, createdAt: p.createdAt.toISOString() })),
    emailAvailable: authMailConfigured(),
    hasPassword,
    returnTo: next === workspacePaths.account ? workspacePaths.home : next,
    linkError: !!query.error,
  };

  return (
    <EncryptionGate owner={session.user.id} lockedAccount={<AccountAccess {...access} />}>
      <WorkspaceApp
        key={workspacePaths.account}
        section="account"
        user={{ name: session.user.name, email: user.email }}
      >
        <AccountAccess {...access} inSettings />
      </WorkspaceApp>
    </EncryptionGate>
  );
}
