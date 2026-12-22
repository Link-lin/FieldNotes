import { PageMessage } from "@/components/layout/PageMessage/PageMessage";
import { Button, ButtonLink } from "@/components/ui/Button/Button";

/** What a screen that threw shows. "All trips" loads the whole page again, so a saved copy can answer offline. */
export function ErrorMessage({ retry }: { retry: () => void }) {
  return (
    <PageMessage
      title="Something went wrong"
      action={
        <div className="cluster">
          <Button variant="fill" onClick={retry}>
            Try again
          </Button>
          <ButtonLink href="/" native>
            All trips
          </ButtonLink>
        </div>
      }
    >
      This screen couldn&apos;t be shown. What you saved is still there. If you are offline, try again once you are
      connected.
    </PageMessage>
  );
}
