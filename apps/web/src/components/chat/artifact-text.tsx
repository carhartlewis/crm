import type { ArtifactPage } from "./artifact-pages.ts";
import { MessageResponse } from "@comp/ui/components/ai-elements/message";

export function ArtifactText({ ext, text }: { ext: string; text: ArtifactPage }) {
  if (Array.isArray(text))
    return (
      <table className="w-full border-collapse text-sm">
        <tbody>
          {Array.from(text.entries(), ([rowNumber, row]) => (
            <tr key={rowNumber}>
              {Array.from(row.entries(), ([columnNumber, cell]) => (
                <td key={columnNumber} className="border px-3 py-1 align-top whitespace-pre-wrap">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );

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
