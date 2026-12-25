"use client";

import { useSearchParams } from "next/navigation";
import { TopBar } from "@/components/top-bar";
import { isProjectId } from "@/lib/paths";
import { NoSuchProject } from "./no-such-project";
import { Workspace } from "./workspace";

export function OpenProject() {
  const id = useSearchParams().get("id");
  if (!isProjectId(id)) {
    return (
      <>
        <TopBar />
        <main className="m-auto w-full max-w-lg px-4 py-10">
          <NoSuchProject />
        </main>
      </>
    );
  }
  // A different project starts with fresh view, selection and layer state.
  return <Workspace key={id} projectId={id} />;
}
