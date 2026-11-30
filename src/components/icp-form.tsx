"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { api } from "./client";

type Props = { id: string; profile: Record<string, unknown>; weights: Record<string, number>; labels: readonly (readonly [string, string])[] };

/** Weight editor with a live total; the server enforces that weights sum to 100. */
export function WeightsForm({ id, profile, weights, labels }: Props) {
  const router = useRouter();
  const [values, setValues] = useState(weights);
  const [message, setMessage] = useState("");
  const total = Object.values(values).reduce((a, b) => a + b, 0);
  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      await api(`icps/${id}`, { ...profile, scoringWeights: values });
      setMessage("Saved as a new draft version. Activate it to use it.");
      router.refresh();
    } catch (err) {
      setMessage((err as { message: string }).message);
    }
  }
  return (
    <form onSubmit={submit} className="space-y-2">
      {labels.map(([key, label]) => (
        <label key={key} className="flex items-center justify-between gap-3 text-sm">{label}
          <input type="number" min={0} max={100} className="input w-24" value={values[key] ?? 0} onChange={(e) => setValues({ ...values, [key]: Number(e.target.value) })} />
        </label>
      ))}
      <p className={`text-sm font-medium ${total === 100 ? "text-emerald-800" : "text-red-800"}`}>Total {total} / 100</p>
      <button className="btn" disabled={total !== 100}>Save weights</button>
      <p role="status" className="text-sm">{message}</p>
    </form>
  );
}
