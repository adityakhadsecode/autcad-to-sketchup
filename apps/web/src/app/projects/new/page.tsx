import type { Metadata } from "next";
import { TopBar } from "@/components/top-bar";
import { NewProjectForm } from "@/features/upload/new-project-form";

export const metadata: Metadata = { title: "New project" };

export default function NewProjectPage() {
  return (
    <>
      <TopBar>
        <span className="truncate">New project</span>
      </TopBar>
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-8 sm:px-6">
        <h1 className="mb-1 text-2xl font-semibold">New project</h1>
        <p className="mb-6 text-muted">
          Upload a 2D floor plan. Its layers and geometry are read exactly as drawn, and nothing in your
          file is changed.
        </p>
        <NewProjectForm />
      </main>
    </>
  );
}
