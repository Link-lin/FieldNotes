import { Button } from "@/components/ui/Button/Button";
import { SparkleIcon } from "@/components/ui/Icon/icons";
import { NEEDS_CONNECTION } from "@/lib/api";
import { useOnline } from "@/lib/connection";

/** Opens the AI Planner about one thing. The planner lives on the server, so without it the button is off (TRIP-13). */
export function AskAiButton({ disabled, ...rest }: Omit<React.ComponentProps<typeof Button>, "title" | "variant">) {
  const online = useOnline();
  return (
    <Button variant="quiet" disabled={disabled || !online} title={online ? undefined : NEEDS_CONNECTION} {...rest}>
      <SparkleIcon /> Ask AI
    </Button>
  );
}
