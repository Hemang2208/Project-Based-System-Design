"use client";

import * as React from "react";
import { ArrowLeft, ArrowRight, RotateCcw, Shuffle } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { Flashcard } from "@/lib/types";
import { cn } from "@/lib/utils";

type DeckState = {
  source: Flashcard[];
  order: number[];
  position: number;
  flipped: boolean;
};

function createDeck(cards: Flashcard[]): DeckState {
  return {
    source: cards,
    order: cards.map((_, index) => index),
    position: 0,
    flipped: false,
  };
}

export function Flashcards({ cards }: { cards: Flashcard[] }) {
  const [storedDeck, setDeck] = React.useState(() => createDeck(cards));
  const deck = storedDeck.source === cards ? storedDeck : createDeck(cards);
  const { order, position, flipped } = deck;
  const active = cards[order[position]];

  const move = (direction: number) => {
    setDeck({
      ...deck,
      flipped: false,
      position:
        (position + direction + order.length) % Math.max(order.length, 1),
    });
  };

  const shuffle = () => {
    const next = [...order];
    for (let index = next.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      [next[index], next[swap]] = [next[swap], next[index]];
    }
    setDeck({ ...deck, order: next, position: 0, flipped: false });
  };

  if (!active) return null;

  return (
    <Card className="p-4 sm:p-5" aria-label="Generated flashcards">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">Flashcards</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Generated from follow-up questions and revision notes.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="secondary">
            {position + 1} / {order.length}
          </Badge>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={shuffle}
            aria-label="Shuffle flashcards"
          >
            <Shuffle aria-hidden="true" />
            Shuffle
          </Button>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setDeck({ ...deck, flipped: !flipped })}
        aria-label={flipped ? "Show question" : "Show answer"}
        className={cn(
          "flex min-h-44 w-full flex-col items-start justify-between rounded-xl border border-border bg-muted/40 p-5 text-left transition-colors hover:bg-accent/60",
        )}
      >
        <div className="flex w-full items-center justify-between gap-2">
          <Badge variant={active.kind === "question" ? "info" : "success"}>
            {active.kind === "question" ? "Follow-up question" : "Revision note"}
          </Badge>
          <RotateCcw className="size-4 text-muted-foreground" aria-hidden="true" />
        </div>
        <p
          aria-live="polite"
          className="mt-6 whitespace-pre-line text-base font-medium leading-relaxed"
        >
          {flipped ? active.back : active.front}
        </p>
        <p className="mt-6 text-xs text-muted-foreground">
          {flipped ? "Click to see the question again" : "Click to flip"}
        </p>
      </button>

      <div className="mt-4 flex items-center justify-between gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => move(-1)}
          aria-label="Previous flashcard"
        >
          <ArrowLeft aria-hidden="true" />
          Previous
        </Button>
        <span className="text-xs text-muted-foreground">{active.source}</span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => move(1)}
          aria-label="Next flashcard"
        >
          Next
          <ArrowRight aria-hidden="true" />
        </Button>
      </div>
    </Card>
  );
}
