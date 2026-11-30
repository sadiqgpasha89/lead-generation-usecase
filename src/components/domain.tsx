import Link from "next/link";
import type { ScoreDimension } from "@/db/schema";
import { SIGNAL_TYPES } from "@/modules/signals/service";
import { ApiForm, type Field } from "./client";
import { Badge, human, Table } from "./ui";

export const COUNTRY_NAMES: Record<string, string> = { IN: "India", AE: "United Arab Emirates", SA: "Saudi Arabia", GB: "United Kingdom", US: "United States" };
export const country = (code: string | null): string => (code ? (COUNTRY_NAMES[code] ?? code) : "Unknown");
export const options = (values: readonly string[]): [string, string][] => values.map((v) => [v, human(v)]);
export const signalOptions = options(SIGNAL_TYPES);

export function ScoreBreakdown({ dimensions, explanation, confidence, version, calculatedAt }: { dimensions: ScoreDimension[]; explanation: string; confidence: number; version: string; calculatedAt: string }) {
  return (
    <div className="space-y-3">
      <p className="text-sm">{explanation}</p>
      <Table caption="Score dimensions" head={["Dimension", "Points", "Why", "Evidence"]} rows={dimensions.map((d) => [
        d.label, <span key="p" className="whitespace-nowrap tabular-nums">{d.points} / {d.max}</span>, d.explanation,
        d.key === "buyingSignals" && d.evidenceIds.length ? <span key="e" className="flex flex-col">{d.evidenceIds.map((id, i) => <Link key={id} className="link" href={`/app/signals/${id}`}>Signal {i + 1}</Link>)}</span> : "—",
      ])} />
      <p className="text-xs text-slate-600">Scoring confidence <Badge>{Math.round(confidence * 100)}%</Badge> · model {version} · calculated {calculatedAt}. Points are computed by rules; no AI model can change them.</p>
    </div>
  );
}

export function icpFields(services: [string, string][], v?: { name: string; serviceOfferingId: string; markets: string[]; industries: string[]; employeeBands: string[]; personas: string[]; technologyIndicators: string[]; signalCategories: string[]; exclusions: string[] }): Field[] {
  return [
    { name: "name", label: "Profile name", required: true, value: v?.name },
    { name: "serviceOfferingId", label: "Service line", type: "select", required: true, options: services, value: v?.serviceOfferingId },
    { name: "markets", label: "Markets (country codes)", type: "codes", help: "For example IN, AE", value: v?.markets },
    { name: "industries", label: "Industries", type: "codes", value: v?.industries },
    { name: "employeeBands", label: "Employee bands", type: "codes", help: "For example 501-1000, 1001-5000", value: v?.employeeBands },
    { name: "personas", label: "Buyer personas", type: "codes", value: v?.personas },
    { name: "technologyIndicators", label: "Technology indicators", type: "codes", value: v?.technologyIndicators },
    { name: "signalCategories", label: "Buying signals", type: "multi", options: signalOptions, value: v?.signalCategories },
    { name: "exclusions", label: "Exclusions (industry, domain or country)", type: "codes", value: v?.exclusions },
  ];
}

const WEIGHTS = [["serviceFit", "Service / ICP fit"], ["industryFit", "Industry and profile"], ["buyingSignals", "Buying signals"], ["personaFit", "Decision-maker relevance"], ["dataConfidence", "Data confidence"], ["engagement", "Engagement"]] as const;
export { WEIGHTS };

export function NewIcp({ services, label = "New ICP" }: { services: [string, string][]; label?: string }) {
  return <ApiForm trigger={label} primary endpoint="icps" fields={icpFields(services)} redirectTo="/app/icp/{id}" />;
}
