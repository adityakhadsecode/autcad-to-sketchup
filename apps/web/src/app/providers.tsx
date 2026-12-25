"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { EngineProvider } from "@/features/engine/engine-provider";
import { ApiRequestError } from "@/lib/api";

/** Only failures that may pass by themselves are worth repeating. */
const isTemporary = (error: Error) =>
  !(error instanceof ApiRequestError) || error.code === "network_error";

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: (count, error) => count < 2 && isTemporary(error) },
        },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <EngineProvider>{children}</EngineProvider>
    </QueryClientProvider>
  );
}
