"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

type FieldInfo = { key: string; label: string; kind: string; ops: string[]; enum?: readonly string[] };
type Opt = [string, string];
type Cond = { id: number; field: string; op: string; value: unknown };
type Grp = { id: number; op: "and" | "or"; not: boolean; children: (Cond | Grp)[] };
type Node = Cond | Grp;

const OP_LABEL: Record<string, string> = { eq: "is", neq: "is not", in: "is any of", nin: "is none of", contains: "contains", ncontains: "does not contain", gte: "at least", lte: "at most", between: "between", has: "has" };
let seq = 1;
const isGrp = (n: Node): n is Grp => "children" in n;

function fromApi(n: unknown): Node {
  const o = n as { op: string; not?: boolean; children?: unknown[]; field?: string; value?: unknown };
  return o.children ? { id: seq++, op: o.op as "and" | "or", not: Boolean(o.not), children: o.children.map(fromApi) } : { id: seq++, field: o.field!, op: o.op, value: o.value };
}
function toApi(n: Node): unknown {
  return isGrp(n) ? { op: n.op, ...(n.not ? { not: true } : {}), children: n.children.map(toApi) } : { field: n.field, op: n.op, ...(n.value === undefined || n.value === "" ? {} : { value: n.value }) };
}
const encode = (v: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(v)))).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export function FilterBuilder({ scope, fields, topics, audiences, initial }: { scope: "companies" | "people"; fields: FieldInfo[]; topics: Opt[]; audiences: Opt[]; initial?: unknown }) {
  const router = useRouter();
  const [root, setRoot] = useState<Grp>(() => (initial ? (fromApi(initial) as Grp).children ? (fromApi(initial) as Grp) : { id: seq++, op: "and", not: false, children: [fromApi(initial)] } : { id: seq++, op: "and", not: false, children: [] }));
  const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
  const blank = (): Cond => { const f = fields[0]!; return { id: seq++, field: f.key, op: f.ops[0]!, value: undefined }; };
  const update = (g: Grp, id: number, fn: (n: Node) => Node | null): Grp => ({ ...g, children: g.children.flatMap((c) => c.id === id ? (fn(c) ? [fn(c)!] : []) : [isGrp(c) ? update(c, id, fn) : c]) });
  const addTo = (g: Grp, id: number, child: Node): Grp => g.id === id ? { ...g, children: [...g.children, child] } : { ...g, children: g.children.map((c) => (isGrp(c) ? addTo(c, id, child) : c)) };

  function run(e: React.FormEvent) {
    e.preventDefault();
    const params = new URLSearchParams({ scope });
    if (root.children.length) params.set("f", encode(toApi(root)));
    router.push(`/app/search?${params}`);
  }

  const ValueInput = (c: Cond) => {
    const f = byKey[c.field]!;
    const set = (value: unknown) => setRoot((r) => update(r, c.id, (n) => ({ ...(n as Cond), value })));
    const label = `Value for ${f.label}`;
    const v = c.value;
    const multi = c.op === "in" || c.op === "nin";
    if (f.kind === "bool") return <select aria-label={label} className="input" value={String(v ?? "")} onChange={(e) => set(e.target.value === "" ? undefined : e.target.value === "true")}><option value="">Select…</option><option value="true">Yes</option><option value="false">No</option></select>;
    if (f.kind === "audience") return <select aria-label={label} className="input" value={String(v ?? "")} onChange={(e) => set(e.target.value)}><option value="">Select audience…</option>{audiences.map(([i, n]) => <option key={i} value={i}>{n}</option>)}</select>;
    if (f.kind === "enum") return multi
      ? <select aria-label={label} multiple className="input" value={(v as string[] | undefined) ?? []} onChange={(e) => set([...e.target.selectedOptions].map((o) => o.value))}>{f.enum!.map((o) => <option key={o}>{o}</option>)}</select>
      : <select aria-label={label} className="input" value={String(v ?? "")} onChange={(e) => set(e.target.value)}><option value="">Select…</option>{f.enum!.map((o) => <option key={o}>{o}</option>)}</select>;
    if (f.kind === "range") {
      const nums = Array.isArray(v) ? (v as number[]) : [v as number | undefined, undefined];
      const n = (x: string) => (x === "" ? undefined : Number(x));
      return c.op === "between"
        ? <span className="flex gap-1"><input aria-label={`${label} minimum`} type="number" min={0} max={100} className="input w-20" value={nums[0] ?? ""} onChange={(e) => set([n(e.target.value), nums[1]])} /><input aria-label={`${label} maximum`} type="number" min={0} max={100} className="input w-20" value={nums[1] ?? ""} onChange={(e) => set([nums[0], n(e.target.value)])} /></span>
        : <input aria-label={label} type="number" min={0} max={100} className="input w-24" value={(Array.isArray(v) ? "" : (v as number | undefined)) ?? ""} onChange={(e) => set(n(e.target.value))} />;
    }
    if (f.kind === "signal") {
      const o = (v as { type?: string; withinDays?: number; includePending?: boolean } | undefined) ?? {};
      return <span className="flex flex-wrap items-center gap-1"><input aria-label="Signal type (optional)" placeholder="type, e.g. funding" className="input w-40" value={o.type ?? ""} onChange={(e) => set({ ...o, type: e.target.value || undefined })} /><input aria-label="Within days" type="number" min={1} max={365} className="input w-20" value={o.withinDays ?? 90} onChange={(e) => set({ ...o, withinDays: Number(e.target.value) })} /><span className="text-xs">days</span><label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={o.includePending ?? false} onChange={(e) => set({ ...o, includePending: e.target.checked })} />include unreviewed</label></span>;
    }
    if (f.kind === "intent") {
      const o = (v as { topicId?: string; minScore?: number; lookbackDays?: number } | undefined) ?? {};
      return <span className="flex flex-wrap items-center gap-1"><select aria-label="Topic" className="input" value={o.topicId ?? ""} onChange={(e) => set({ ...o, topicId: e.target.value })}><option value="">Select topic…</option>{topics.map(([i, n]) => <option key={i} value={i}>{n}</option>)}</select><input aria-label="Minimum intent score" type="number" min={0} max={100} className="input w-20" value={o.minScore ?? 0} onChange={(e) => set({ ...o, minScore: Number(e.target.value) })} /><span className="text-xs">min score,</span><input aria-label="Lookback days" type="number" min={1} max={365} className="input w-20" value={o.lookbackDays ?? 30} onChange={(e) => set({ ...o, lookbackDays: Number(e.target.value) })} /><span className="text-xs">days</span></span>;
    }
    return <input aria-label={label} className="input w-56" placeholder={multi || f.kind === "list" && multi ? "comma separated" : ""} value={Array.isArray(v) ? (v as string[]).join(", ") : String(v ?? "")}
      onChange={(e) => set(multi ? e.target.value.split(",").map((s) => s.trim()).filter(Boolean) : e.target.value)} />;
  };

  const Render = (n: Node, depth: number, parent?: Grp): React.ReactNode => {
    if (!isGrp(n)) {
      const f = byKey[n.field]!;
      return (
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label="Field" className="input w-auto" value={n.field} onChange={(e) => { const nf = byKey[e.target.value]!; setRoot((r) => update(r, n.id, () => ({ id: n.id, field: nf.key, op: nf.ops[0]!, value: undefined }))); }}>{fields.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
          <select aria-label="Operator" className="input w-auto" value={n.op} onChange={(e) => setRoot((r) => update(r, n.id, (c) => ({ ...(c as Cond), op: e.target.value, value: undefined })))}>{f.ops.map((o) => <option key={o} value={o}>{OP_LABEL[o] ?? o}</option>)}</select>
          {ValueInput(n)}
          <button type="button" className="btn btn-sm" aria-label="Remove condition" onClick={() => setRoot((r) => update(r, n.id, () => null))}>Remove</button>
        </div>
      );
    }
    return (
      <fieldset className={`space-y-2 rounded border border-slate-300 p-3 ${depth ? "bg-slate-50" : ""}`}>
        <legend className="flex items-center gap-2 px-1 text-xs font-semibold uppercase text-slate-600">
          <select aria-label="Match mode" className="input w-auto" value={n.op} onChange={(e) => setRoot((r) => (r.id === n.id ? { ...r, op: e.target.value as "and" | "or" } : update(r, n.id, (g) => ({ ...(g as Grp), op: e.target.value as "and" | "or" }))))}><option value="and">Match all of</option><option value="or">Match any of</option></select>
          <label className="flex items-center gap-1 font-normal normal-case"><input type="checkbox" checked={n.not} onChange={(e) => setRoot((r) => (r.id === n.id ? { ...r, not: e.target.checked } : update(r, n.id, (g) => ({ ...(g as Grp), not: e.target.checked }))))} />Negate group</label>
          {parent && <button type="button" className="btn btn-sm font-normal normal-case" onClick={() => setRoot((r) => update(r, n.id, () => null))}>Remove group</button>}
        </legend>
        {n.children.length === 0 && <p className="text-sm text-slate-600">No conditions yet — results are unfiltered.</p>}
        {n.children.map((c) => <div key={c.id}>{Render(c, depth + 1, n)}</div>)}
        <div className="flex gap-2">
          <button type="button" className="btn btn-sm" onClick={() => setRoot((r) => addTo(r, n.id, blank()))}>Add condition</button>
          {depth < 3 && <button type="button" className="btn btn-sm" onClick={() => setRoot((r) => addTo(r, n.id, { id: seq++, op: "and", not: false, children: [blank()] }))}>Add group</button>}
        </div>
      </fieldset>
    );
  };

  return (
    <form onSubmit={run} className="mb-4 space-y-3">
      {Render(root, 0)}
      <button className="btn btn-primary" type="submit">Search</button>
    </form>
  );
}
