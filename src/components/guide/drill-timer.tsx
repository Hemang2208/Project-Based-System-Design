"use client";

import * as React from "react";
import { Pause, Play, RotateCcw, Timer } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

const DURATIONS = [20, 25] as const;

function formatTime(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

export function DrillTimer() {
  const [duration, setDuration] = React.useState<number>(25);
  const [remaining, setRemaining] = React.useState(25 * 60);
  const [running, setRunning] = React.useState(false);

  React.useEffect(() => {
    if (!running) return;
    const interval = window.setInterval(() => {
      setRemaining((current) => {
        if (current <= 1) {
          setRunning(false);
          return 0;
        }
        return current - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [running]);

  const changeDuration = (minutes: number) => {
    setDuration(minutes);
    setRemaining(minutes * 60);
    setRunning(false);
  };

  const reset = () => {
    setRunning(false);
    setRemaining(duration * 60);
  };

  const elapsed = duration * 60 - remaining;

  return (
    <section
      aria-label="Interview drill timer"
      className="rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Timer className="size-4 text-muted-foreground" aria-hidden="true" />
          Interview drill
        </div>
        <div className="flex gap-1" role="group" aria-label="Timer duration">
          {DURATIONS.map((minutes) => (
            <Button
              key={minutes}
              type="button"
              size="sm"
              variant={duration === minutes ? "secondary" : "ghost"}
              onClick={() => changeDuration(minutes)}
              aria-pressed={duration === minutes}
            >
              {minutes} min
            </Button>
          ))}
        </div>
      </div>

      <div className="mt-4 flex items-center gap-4">
        <output
          aria-live="polite"
          aria-label="Time remaining"
          className={cn(
            "font-mono text-3xl font-semibold tabular-nums tracking-tight",
            remaining === 0 && "text-destructive",
          )}
        >
          {formatTime(remaining)}
        </output>
        <div className="flex flex-1 flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="sm"
            onClick={() => setRunning((current) => !current)}
            disabled={remaining === 0}
            aria-label={running ? "Pause timer" : "Start timer"}
          >
            {running ? (
              <Pause aria-hidden="true" />
            ) : (
              <Play aria-hidden="true" />
            )}
            {running ? "Pause" : "Start"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={reset}
            aria-label="Reset timer"
          >
            <RotateCcw aria-hidden="true" />
            Reset
          </Button>
        </div>
      </div>

      <Progress
        className="mt-4"
        value={(elapsed / (duration * 60)) * 100}
        aria-label="Elapsed drill time"
      />
    </section>
  );
}
