import { MessageResponse } from "@crm/ui/components/ai-elements/message";

export function ArtifactText({ ext, text }: { ext: string; text: string }) {
  if (ext === "md" || ext === "markdown") return <MessageResponse>{text}</MessageResponse>;

  if (ext === "pptx" || ext === "odp") {
    const [heading, ...body] = text.split("\n\n");

    return (
      <section className="mx-auto flex aspect-video w-full flex-col justify-center gap-5 border bg-card p-8">
        <h3 className="text-3xl font-semibold">{heading}</h3>
        <p className="whitespace-pre-wrap">{body.join("\n\n")}</p>
      </section>
    );
  }

  if (ext === "docx" || ext === "odt")
    return (
      <div className="mx-auto max-w-prose whitespace-pre-wrap font-serif leading-relaxed">
        {text}
      </div>
    );

  return <pre className="whitespace-pre-wrap break-words text-sm">{text}</pre>;
}
