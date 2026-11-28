"use client";

import * as React from "react";
import { Calculator, Info, RotateCcw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { calculateCapacity, type CapacityInputs } from "@/lib/capacity";
import { formatBytes, formatCount } from "@/lib/utils";

const DEFAULTS: CapacityInputs = {
  dau: 100_000,
  requestsPerUser: 20,
  readRatio: 80,
  payloadKb: 2,
  retentionDays: 365,
  peakFactor: 10,
};

type FieldKey = keyof CapacityInputs;

const FIELDS: {
  key: FieldKey;
  label: string;
  hint: string;
  suffix: string;
}[] = [
  { key: "dau", label: "Daily active users", hint: "DAU", suffix: "users" },
  {
    key: "requestsPerUser",
    label: "Requests per user per day",
    hint: "Reads + writes",
    suffix: "requests",
  },
  { key: "readRatio", label: "Read / write ratio", hint: "Read percentage", suffix: "%" },
  {
    key: "payloadKb",
    label: "Average payload size",
    hint: "Request + response estimate",
    suffix: "KB",
  },
  {
    key: "retentionDays",
    label: "Retention period",
    hint: "How long data is kept",
    suffix: "days",
  },
  {
    key: "peakFactor",
    label: "Peak factor",
    hint: "Peak ÷ average traffic",
    suffix: "×",
  },
];

export function CapacityCalculator() {
  const [values, setValues] = React.useState<Record<FieldKey, string>>(() =>
    Object.fromEntries(
      Object.entries(DEFAULTS).map(([key, value]) => [key, String(value)]),
    ) as Record<FieldKey, string>,
  );

  const inputs = React.useMemo(
    () =>
      Object.fromEntries(
        Object.entries(values).map(([key, value]) => [key, Number(value)]),
      ) as CapacityInputs,
    [values],
  );
  const result = React.useMemo(() => calculateCapacity(inputs), [inputs]);

  const reset = () => {
    setValues(
      Object.fromEntries(
        Object.entries(DEFAULTS).map(([key, value]) => [key, String(value)]),
      ) as Record<FieldKey, string>,
    );
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6 lg:py-14">
      <header className="mb-8">
        <Badge variant="outline" className="mb-4">
          Interview tool
        </Badge>
        <h1 className="flex items-center gap-3 text-3xl font-semibold tracking-tight sm:text-4xl">
          <Calculator className="size-7 text-muted-foreground" aria-hidden="true" />
          Capacity calculator
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted-foreground">
          Enter your assumptions and see the arithmetic interviewers expect:
          total requests, QPS, peak QPS, bandwidth and retained storage.
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-[360px_minmax(0,1fr)]">
        <Card className="h-fit">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <CardTitle className="text-lg">Inputs</CardTitle>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={reset}
              aria-label="Reset calculator inputs"
            >
              <RotateCcw aria-hidden="true" />
              Reset
            </Button>
          </CardHeader>
          <CardContent className="space-y-4">
            {FIELDS.map((field) => (
              <div key={field.key} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor={field.key}>{field.label}</Label>
                  <span className="text-[11px] text-muted-foreground">
                    {field.hint}
                  </span>
                </div>
                <div className="relative">
                  <Input
                    id={field.key}
                    type="number"
                    min={0}
                    step="any"
                    value={values[field.key]}
                    onChange={(event) =>
                      setValues((current) => ({
                        ...current,
                        [field.key]: event.target.value,
                      }))
                    }
                    className="pr-16 font-mono tabular-nums"
                    aria-describedby={`${field.key}-hint`}
                  />
                  <span
                    id={`${field.key}-hint`}
                    className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[11px] text-muted-foreground"
                  >
                    {field.suffix}
                  </span>
                </div>
              </div>
            ))}
            <p className="flex gap-2 rounded-lg bg-muted p-3 text-xs leading-relaxed text-muted-foreground">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              Storage assumes one uncompressed copy of the payload and no
              replication. Multiply by your replication factor when needed.
            </p>
          </CardContent>
        </Card>

        <div className="space-y-6">
          {!result && (
            <Card className="p-6 text-sm text-destructive">
              Enter non-negative numbers with at least one DAU and one request
              per user.
            </Card>
          )}

          {result && (
            <>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {[
                  {
                    label: "Average QPS",
                    value: formatCount(result.averageQps),
                    detail: `${formatCount(result.totalRequests)} requests/day`,
                  },
                  {
                    label: "Peak QPS",
                    value: formatCount(result.peakQps),
                    detail: `${inputs.peakFactor}× average`,
                  },
                  {
                    label: "Peak bandwidth",
                    value: `${formatBytes(result.peakBandwidthBytes)}/s`,
                    detail: `${formatBytes(result.averageBandwidthBytes)}/s average`,
                  },
                  {
                    label: "Retained storage",
                    value: formatBytes(result.storageBytes),
                    detail: `${formatBytes(result.dailyDataBytes)}/day × ${inputs.retentionDays} days`,
                  },
                ].map((metric) => (
                  <Card key={metric.label} className="p-4">
                    <p className="text-xs font-medium text-muted-foreground">
                      {metric.label}
                    </p>
                    <p className="mt-2 font-mono text-2xl font-semibold tabular-nums">
                      {metric.value}
                    </p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {metric.detail}
                    </p>
                  </Card>
                ))}
              </div>

              <Card>
                <CardHeader>
                  <CardTitle className="text-lg">Read / write split</CardTitle>
                </CardHeader>
                <CardContent className="grid gap-3 sm:grid-cols-2">
                  <div className="rounded-lg border border-border bg-muted/40 p-4">
                    <p className="text-xs text-muted-foreground">Reads</p>
                    <p className="mt-1 font-mono text-xl font-semibold">
                      {formatCount(result.readQps)} reads/s
                    </p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {formatCount(result.readsPerDay)} per day
                    </p>
                  </div>
                  <div className="rounded-lg border border-border bg-muted/40 p-4">
                    <p className="text-xs text-muted-foreground">Writes</p>
                    <p className="mt-1 font-mono text-xl font-semibold">
                      {formatCount(result.writeQps)} writes/s
                    </p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {formatCount(result.writesPerDay)} per day
                    </p>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-lg">Show your working</CardTitle>
                </CardHeader>
                <CardContent>
                  <ol className="space-y-3">
                    {result.steps.map((step, index) => (
                      <li
                        key={step.label}
                        className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border pb-3 last:border-0 last:pb-0"
                      >
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {String(index + 1).padStart(2, "0")}
                        </span>
                        <span className="w-full text-sm font-medium sm:w-44">
                          {step.label}
                        </span>
                        <code className="rounded bg-muted px-2 py-1 font-mono text-[11px] text-muted-foreground">
                          {step.expression}
                        </code>
                        <span className="ml-auto font-mono text-sm font-semibold">
                          {step.value}
                        </span>
                      </li>
                    ))}
                  </ol>
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
