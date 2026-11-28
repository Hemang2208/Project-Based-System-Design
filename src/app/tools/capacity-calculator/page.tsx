import type { Metadata } from "next";

import { CapacityCalculator } from "@/components/capacity-calculator";

export const metadata: Metadata = {
  title: "Capacity calculator",
  description:
    "Estimate QPS, peak QPS, bandwidth and storage from DAU, request rate, read/write ratio, payload size and retention, with each calculation shown.",
  alternates: { canonical: "/tools/capacity-calculator" },
};

export default function CapacityCalculatorPage() {
  return <CapacityCalculator />;
}
