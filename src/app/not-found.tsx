import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-md p-10 text-center">
      <h1 className="text-xl font-semibold">Not found</h1>
      <p className="mt-2 text-slate-600">This record does not exist or you cannot access it.</p>
      <Link className="btn btn-primary mt-4" href="/app/overview">Back to overview</Link>
    </main>
  );
}
