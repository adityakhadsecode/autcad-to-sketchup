"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { Button } from "@/components/button";
import { useConfig } from "@/lib/queries";
import { connect } from "./connection";
import { Engine } from "./engine";
import { Python } from "./python";

/** "server": drawings are processed elsewhere, and this page has nothing to do with it. */
type EngineState = "server" | "loading" | "ready" | "failed";

const EngineContext = createContext<EngineState>("server");

export const useEngineState = () => useContext(EngineContext);

/** What a job in the queue is waiting for. */
export const WAITING_FOR: Record<EngineState, string> = {
  server: "Waiting for a free processor",
  loading: "Loading the CAD engine into your browser",
  ready: "Waiting for the CAD engine",
  failed: "Waiting for the CAD engine",
};

/**
 * Lets this browser do the CAD work of its user, if the server wants that. It goes on while the user moves between
 * pages, and ends when the tab is closed.
 */
export function EngineProvider({ children }: { children: React.ReactNode }) {
  const isNeeded = useConfig().data?.engine === "browser";
  const [progress, setProgress] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    if (!isNeeded) return;
    let ended = false;
    let disconnect = () => {};
    void (async () => {
      try {
        const response = await fetch("/engine/current.json");
        if (!response.ok) throw new Error(`the server answered ${response.status}`);
        const { version } = (await response.json()) as { version: string };
        if (ended) return;
        const engine = new Engine(() => new Python(`/engine/${version}/worker.mjs`));
        // Right away: tasks may wait for it already, and are worked on as soon as it is loaded.
        disconnect = connect(engine);
        await engine.prepare();
        if (!ended) setProgress("ready");
      } catch (error) {
        console.error("The CAD engine could not be loaded", error);
        disconnect();
        if (!ended) setProgress("failed");
      }
    })();
    return () => {
      ended = true;
      disconnect();
    };
  }, [isNeeded]);

  const state = isNeeded ? progress : "server";
  return (
    <EngineContext value={state}>
      {state === "failed" && (
        <div role="alert" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-panel px-4 py-2 text-sm">
          <p className="min-w-0 flex-1">
            <strong className="font-semibold">The CAD engine could not be loaded.</strong> Your browser needs it to
            read drawings and build models. Check your connection and reload the page.
          </p>
          <Button size="sm" onClick={() => window.location.reload()}>
            Reload page
          </Button>
        </div>
      )}
      {children}
    </EngineContext>
  );
}
