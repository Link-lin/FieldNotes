import { PageMessage } from "@/components/layout/PageMessage/PageMessage";
import { ButtonLink } from "@/components/ui/Button/Button";

export const metadata = { title: "Page not found · Field Notes" };

export default function NotFound() {
  return (
    <main>
      <PageMessage title="Page not found" action={<ButtonLink href="/">All trips</ButtonLink>}>
        There is nothing at this address.
      </PageMessage>
    </main>
  );
}
