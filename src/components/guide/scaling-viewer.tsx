"use client";

import { AlertTriangle, ArrowRight, Gauge, Users } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ScalingStage } from "@/lib/types";

export function ScalingViewer({ stages }: { stages: ScalingStage[] }) {
  if (stages.length === 0) return null;

  return (
    <Card className="overflow-hidden p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Progressive scaling strategy</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Traffic estimate → bottleneck → change → new trade-off.
          </p>
        </div>
        <Badge variant="outline">{stages.length} stages</Badge>
      </div>

      <Tabs defaultValue={stages[0].users} aria-label="Scaling stages">
        <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1 bg-muted/60 p-1">
          {stages.map((stage) => (
            <TabsTrigger
              key={stage.users}
              value={stage.users}
              className="min-w-fit px-2.5 py-1.5 font-mono text-[11px]"
            >
              {stage.users}
            </TabsTrigger>
          ))}
        </TabsList>

        {stages.map((stage, index) => (
          <TabsContent key={stage.users} value={stage.users}>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-lg border border-border bg-muted/40 p-3">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <Users className="size-3.5" aria-hidden="true" />
                  Stage {index + 1}
                </div>
                <p className="mt-2 font-mono text-lg font-semibold">
                  {stage.users} users
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {stage.traffic}
                </p>
              </div>

              <div className="rounded-lg border border-border bg-muted/40 p-3">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <AlertTriangle className="size-3.5" aria-hidden="true" />
                  Bottleneck
                </div>
                <p className="mt-2 text-sm leading-relaxed">{stage.bottleneck}</p>
              </div>

              <div className="rounded-lg border border-border bg-muted/40 p-3">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                  Specific change
                </div>
                <p className="mt-2 text-sm leading-relaxed">{stage.change}</p>
              </div>

              <div className="rounded-lg border border-border bg-muted/40 p-3">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <Gauge className="size-3.5" aria-hidden="true" />
                  New trade-off
                </div>
                <p className="mt-2 text-sm leading-relaxed">{stage.tradeoff}</p>
              </div>
            </div>
          </TabsContent>
        ))}
      </Tabs>
    </Card>
  );
}
