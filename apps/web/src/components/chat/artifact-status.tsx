import { Spinner } from "@comp/ui/components/spinner";

export function ArtifactStatus({ message }: { message?: string }) {
  return (
    <output className="flex h-full min-h-28 flex-1 items-center justify-center gap-2 px-6 py-8 text-center text-sm text-muted-foreground">
      {!message && <Spinner aria-hidden="true" />}
      {message ?? "Opening preview…"}
    </output>
  );
}
