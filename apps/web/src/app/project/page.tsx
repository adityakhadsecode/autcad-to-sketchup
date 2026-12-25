import type { Metadata } from "next";
import { Suspense } from "react";
import { OpenProject } from "@/features/workspace/open-project";

export const metadata: Metadata = { title: "Drawing" };

/** One file serves every project, because the web app is exported as static files. The ID is in the query. */
export default function ProjectPage() {
  return (
    <Suspense>
      <OpenProject />
    </Suspense>
  );
}
