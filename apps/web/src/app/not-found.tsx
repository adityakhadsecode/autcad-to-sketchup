import { ButtonLink } from "@/components/button";
import { TopBar } from "@/components/top-bar";

export default function NotFound() {
  return (
    <>
      <TopBar />
      <main className="m-auto px-6 py-16 text-center">
        <h1 className="mb-2 text-xl font-semibold">Page not found</h1>
        <p className="mb-5 text-muted">There is nothing at this address.</p>
        <ButtonLink href="/">Go to projects</ButtonLink>
      </main>
    </>
  );
}
