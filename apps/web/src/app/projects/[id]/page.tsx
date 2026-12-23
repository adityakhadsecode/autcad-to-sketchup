import type { Metadata } from "next";
import { Workspace } from "@/features/workspace/workspace";

export const metadata: Metadata = { title: "Drawing" };

export default async function ProjectPage({ params }: PageProps<"/projects/[id]">) {
  const { id } = await params;
  // A different project starts with fresh view, selection and layer state.
  return <Workspace key={id} projectId={id} />;
}
