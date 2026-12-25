import { ButtonLink } from "@/components/button";
import { Notice } from "@/components/notice";

export function NoSuchProject() {
  return (
    <Notice
      tone="error"
      title="This project does not exist"
      actions={<ButtonLink href="/">Go to projects</ButtonLink>}
    >
      It may have been deleted, or it was created in another browser.
    </Notice>
  );
}
