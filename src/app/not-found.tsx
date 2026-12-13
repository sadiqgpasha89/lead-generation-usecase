import Link from "next/link";
import { LogoMark } from "@/components/icons";

export default function NotFound() {
  return (
    <main className="grid min-h-[70vh] place-items-center px-6 text-center">
      <div>
        <LogoMark className="mx-auto h-10 w-10" />
        <p className="mt-6 text-sm font-semibold text-indigo-600">404</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Page not found</h1>
        <p className="mt-2 max-w-sm text-slate-600">This record does not exist, or you do not have access to it.</p>
        <div className="mt-6 flex justify-center gap-2"><Link className="btn btn-primary" href="/app/overview">Go to overview</Link><Link className="btn" href="/">Home</Link></div>
      </div>
    </main>
  );
}
