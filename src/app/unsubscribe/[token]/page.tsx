import { UnsubscribeForm } from "@/components/public-forms";

export const metadata = { title: "Unsubscribe", robots: { index: false } };

export default async function Unsubscribe({ params }: { params: Promise<{ token: string }> }) {
  return (
    <main className="mx-auto mt-16 max-w-md px-4">
      <h1 className="mb-4 text-xl font-semibold">Email preferences</h1>
      <div className="card"><UnsubscribeForm token={(await params).token} /></div>
    </main>
  );
}
