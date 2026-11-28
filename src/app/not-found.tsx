import Link from "next/link";

import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="mx-auto flex w-full max-w-xl flex-col items-center px-4 py-24 text-center">
      <p className="font-mono text-sm text-muted-foreground">404</p>
      <h1 className="mt-3 text-3xl font-semibold tracking-tight">
        This guide is not in the handbook
      </h1>
      <p className="mt-3 text-sm text-muted-foreground">
        The link may be outdated. Browse the overview or press ⌘K / Ctrl+K to
        search all 25 guides.
      </p>
      <div className="mt-6 flex gap-3">
        <Button asChild>
          <Link href="/">Back to overview</Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/learning-path">Open learning path</Link>
        </Button>
      </div>
    </div>
  );
}
