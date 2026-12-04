import { Option, Schema } from "effect";

export type DraftText = { body: string; revision: number };

const decodeDraft = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ body: Schema.String, revision: Schema.Int })),
);

export function recoverDraft(raw: string | null, legacy: string | null): DraftText | null {
  return Option.getOrElse(decodeDraft(raw), () =>
    legacy === null ? null : { body: legacy, revision: -1 },
  );
}

/** Only an observed save can advance the base revision of unsaved edits. */
export class PolicyDraft {
  remote: DraftText;
  local: DraftText | null;
  editorKey = 0;
  error = "";
  private writing: DraftText | null = null;
  private saving: Promise<boolean> | null = null;

  constructor(
    remote: DraftText,
    recovered: DraftText | null,
    private readonly write: (edit: DraftText) => Promise<void>,
    private readonly persist: (edit: DraftText | null) => void,
    private readonly notify: () => void,
  ) {
    this.remote = remote;
    this.local = recovered?.body === remote.body ? null : recovered;
  }

  get text() {
    return this.local?.body ?? this.remote.body;
  }

  get conflict() {
    return this.local !== null && this.local.revision !== this.remote.revision;
  }

  observe(next: DraftText) {
    if (next.revision <= this.remote.revision) return;
    const previousText = this.text;
    const previousLocal = this.local;
    this.remote = next;

    if (this.local?.body === next.body) {
      this.local = null;
    } else if (
      this.local &&
      this.writing?.body === next.body &&
      this.writing.revision + 1 === next.revision
    ) {
      this.local = { ...this.local, revision: next.revision };
    }

    if (this.text !== previousText) this.editorKey++;
    this.error = "";

    if (this.local !== previousLocal) this.persist(this.local);
    this.notify();
  }

  edit(body: string) {
    this.local = { body, revision: this.local?.revision ?? this.remote.revision };
    this.persist(this.local);
    this.notify();
  }

  resolve(keepMine: boolean) {
    this.local = keepMine ? { body: this.text, revision: this.remote.revision } : null;

    if (!keepMine) this.editorKey++;
    this.error = "";
    this.persist(this.local);
    this.notify();
  }

  async flush(): Promise<boolean> {
    if (this.saving && !(await this.saving)) return false;

    if (this.saving) return this.flush();

    if (!this.local) return true;

    if (this.conflict) return false;
    const edit = this.local;
    this.writing = edit;
    this.saving = this.write(edit)
      .then(() => {
        this.observe({ body: edit.body, revision: edit.revision + 1 });

        return !this.conflict;
      })
      .catch((error: Error) => {
        this.error = error.message;
        this.notify();

        return false;
      })
      .finally(() => {
        this.writing = null;
        this.saving = null;
      });

    return this.saving;
  }
}
