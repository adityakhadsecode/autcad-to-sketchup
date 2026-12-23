import { ButtonLink } from "@/components/button";
import { TopBar } from "@/components/top-bar";
import { ProjectList } from "@/features/projects/project-list";

export default function DashboardPage() {
  return (
    <>
      <TopBar />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
        <div className="mb-5 flex items-center justify-between gap-4">
          <h1 className="text-2xl font-semibold">Projects</h1>
          <ButtonLink href="/projects/new" variant="primary">
            New project
          </ButtonLink>
        </div>
        <ProjectList />
      </main>
    </>
  );
}
