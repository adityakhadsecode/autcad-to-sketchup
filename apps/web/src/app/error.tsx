"use client";

import { useEffect } from "react";
import { Button } from "@/components/button";
import { TopBar } from "@/components/top-bar";

export default function ErrorPage({ error, retry }: { error: Error; retry: () => void }) {
  useEffect(() => console.error(error), [error]);
  return (
    <>
      <TopBar />
      <main className="m-auto px-6 py-16 text-center" role="alert">
        <h1 className="mb-2 text-xl font-semibold">This page stopped working</h1>
        <p className="mb-5 text-muted">Your projects are not affected. Try opening the page again.</p>
        <Button onClick={() => retry()}>Try again</Button>
      </main>
    </>
  );
}
