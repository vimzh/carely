import { redirect } from "next/navigation";
import { after } from "next/server";

import { auth } from "@/auth";
import { CareRecipientsManager } from "@/components/care-recipients-manager";
import { ContactsManager } from "@/components/contacts-manager";
import { DashboardPageHeader } from "@/components/dashboard-page-header";
import { syncPendingCareRecipientMemory } from "@/lib/care-recipient-memory";
import { listCareRecipients, listContacts } from "@/lib/contacts-db";

export default async function ContactsPage() {
  const session = await auth();
  const ownerEmail = session?.user?.email?.trim().toLowerCase();
  if (!ownerEmail) redirect("/");
  const recipients = listCareRecipients(ownerEmail);
  after(() => syncPendingCareRecipientMemory(ownerEmail));

  return (
    <>
      <DashboardPageHeader
        title="Contacts"
        description="Manage the people Carely supports and trusted contacts for family reference."
      />
      <div className="flex flex-col gap-10">
        <CareRecipientsManager initialRecipients={recipients} />
        <ContactsManager initialContacts={listContacts(ownerEmail)} />
      </div>
    </>
  );
}
