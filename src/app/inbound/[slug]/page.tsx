import { notFound } from "next/navigation";
import { PublicInboundFormClient } from "@/components/public-inbound-form";
import { getPublicFormBySlug } from "@/modules/inbound/service";

export default async function PublicInboundPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const row = await getPublicFormBySlug(slug);
  if (!row) notFound();
  return (
    <main className="mx-auto mt-12 max-w-lg px-4">
      <h1 className="text-2xl font-semibold">{row.form.name}</h1>
      <p className="mb-4 text-sm text-slate-600">{row.orgName}{row.serviceName ? ` · ${row.serviceName}` : ""}</p>
      <div className="card">
        <PublicInboundFormClient slug={slug} questions={row.form.questions} />
      </div>
    </main>
  );
}
