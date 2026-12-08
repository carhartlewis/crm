import { useState } from "react";
import checkmark from "@carbon/icons/es/checkmark/16.js";
import { carbonIcon } from "@comp/ui/components/icon";
import { websiteError, workspaceNameError, type WorkspaceInput } from "@comp/core/workspace";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Avatar, AvatarFallback, AvatarImage } from "@comp/ui/components/avatar";
import { initials } from "../../lib/initials.ts";
import { sessionQuery } from "../../lib/session.ts";
import { Button } from "@comp/ui/components/button";
import { Checkbox } from "@comp/ui/components/checkbox";
import { Input } from "@comp/ui/components/input";
import { FieldGroup, FieldSet } from "@comp/ui/components/field";
import { revalidateLogic, useForm, useStore } from "@tanstack/react-form";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { NuqsAdapter } from "nuqs/adapters/tanstack-router";
import { TextField } from "../text-field.tsx";
import { setupQuestions } from "./setup-questions.ts";

const CheckIcon = carbonIcon(checkmark);

const focusQuestion = (heading: HTMLHeadingElement | null) =>
  heading?.focus({ preventScroll: true });

const exclusive = (option: string) =>
  option === "Don't know" || option.startsWith("No ") || option === "Little or no effect";

const stepParser = parseAsStringLiteral([
  "details",
  ...setupQuestions.map((question) => question.id),
])
  .withDefault("details")
  .withOptions({ history: "push" });

const hasAnswer = (answer: string | string[] | undefined) =>
  Array.isArray(answer) ? answer.length > 0 : Boolean(answer?.trim());

const emptyAnswers: Record<string, string | string[]> = {};
const blankWorkspace = { name: "", website: "", answers: emptyAnswers, detailsSubmitted: false };

interface WorkspaceFormProps {
  readonly onSubmit: (value: WorkspaceInput) => Promise<void>;
  readonly onCancel?: () => void;
}

export function WorkspaceForm(props: WorkspaceFormProps) {
  return (
    <NuqsAdapter>
      <WorkspaceSetup {...props} />
    </NuqsAdapter>
  );
}

function WorkspaceSetup({ onSubmit, onCancel }: WorkspaceFormProps) {
  const { data: session } = useSuspenseQuery(sessionQuery);
  const user = session?.user;
  const [step, setStep] = useQueryState("step", stepParser);

  const [advancingStep, setAdvancingStep] = useState<string | null>(null);
  const advancing = advancingStep === step;

  const form = useForm({
    defaultValues: blankWorkspace,
    validationLogic: revalidateLogic({ mode: "blur", modeAfterSubmission: "change" }),
    onSubmit: async ({ value }) => {
      if (!value.detailsSubmitted || step === "details") {
        form.setFieldValue("detailsSubmitted", true);
        await setStep(setupQuestions[0]?.id ?? null);

        return;
      }

      const index = setupQuestions.findIndex((q) => q.id === step);
      const firstMissing = setupQuestions.findIndex((q) => !hasAnswer(value.answers[q.id]));

      if (firstMissing >= 0 && firstMissing <= index) {
        await setStep(setupQuestions[firstMissing]?.id ?? null);

        return;
      }

      const next = setupQuestions[index + 1];

      if (next) {
        await setStep(next.id);

        return;
      }

      await onSubmit({
        name: value.name,
        website: value.website,
        setupAnswers: value.answers,
      }).catch(() => undefined);
    },
  });

  const detailsSubmitted = useStore(form.store, (state) => state.values.detailsSubmitted);
  const index = detailsSubmitted ? setupQuestions.findIndex((q) => q.id === step) : -1;
  const question = setupQuestions[index];
  const values = useStore(form.store, (state) => state.values.answers);
  const answer = question && values[question.id];

  const selfAnswer =
    question?.selfAnswer && user && (user[question.selfAnswer]?.trim() || user.email);

  const updateAnswer = (next: string | string[]) => {
    if (question) form.setFieldValue("answers", (current) => ({ ...current, [question.id]: next }));
  };

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();

        if (!advancing) void form.handleSubmit();
      }}
      className="flex min-h-0 w-full max-w-md flex-col gap-5 text-left"
    >
      {question && (
        <div aria-live="polite" className="flex flex-col gap-1">
          <p className="text-xs font-medium tabular-nums text-muted-foreground">
            Question {index + 1} of {setupQuestions.length}
          </p>
          <h2
            key={question?.id ?? "details"}
            ref={question ? focusQuestion : undefined}
            tabIndex={-1}
            id="workspace-question"
            className="text-xl font-medium tracking-tight text-balance outline-none"
          >
            {question.label}
          </h2>
          {question?.choices.length ? (
            <p className="text-sm text-muted-foreground">
              {question.multiple ? "Select all that apply." : "Select one."}
            </p>
          ) : null}
        </div>
      )}
      <FieldGroup hidden={Boolean(question)} className={question ? "hidden" : undefined}>
        <form.Field
          name="name"
          listeners={{ onChange: () => form.setFieldValue("detailsSubmitted", false) }}
          validators={{ onDynamic: ({ value }) => workspaceNameError(value) }}
        >
          {(field) => (
            <TextField
              density="hero"
              field={field}
              label="Workspace name"
              placeholder="Acme Inc."
              autoComplete="organization"
            />
          )}
        </form.Field>
        <form.Field
          name="website"
          listeners={{ onChange: () => form.setFieldValue("detailsSubmitted", false) }}
          validators={{ onDynamic: ({ value }) => websiteError(value) }}
        >
          {(field) => (
            <TextField
              density="hero"
              field={field}
              label="Website"
              placeholder="acme.com"
              inputMode="url"
              autoComplete="url"
              description="Your company's site. We use it to recognise your team's domain."
            />
          )}
        </form.Field>
      </FieldGroup>
      {question && (
        <FieldSet key={question.id} aria-labelledby="workspace-question" className="min-h-0">
          {selfAnswer && user && (
            <Button
              type="button"
              variant={answer === selfAnswer ? "default" : "outline"}
              aria-pressed={answer === selfAnswer}
              size="hero"
              onClick={async (event) => {
                if (advancing) return;

                const button = event.currentTarget;

                updateAnswer(selfAnswer);
                setAdvancingStep(step);
                await new Promise<void>((resolve) => setTimeout(resolve, 600));

                // Back, Cancel, or browser navigation can remove this question during confirmation.
                if (button.isConnected) await form.handleSubmit();
                setAdvancingStep((pending) => (pending === step ? null : pending));
              }}
            >
              <Avatar size="sm" aria-hidden="true">
                {user.image && <AvatarImage src={user.image} alt="" />}
                <AvatarFallback>{initials(user.name || user.email)}</AvatarFallback>
              </Avatar>
              <span className="min-w-0 truncate">Me ({user.name || user.email})</span>
              {answer === selfAnswer && <CheckIcon aria-hidden="true" />}
            </Button>
          )}
          {question.choices.length === 0 ? (
            <Input
              density="hero"
              key={question.id}
              aria-label={question.label}
              readOnly={advancing}
              placeholder="Enter an answer or “Don’t know”"
              maxLength={320}
              value={Array.isArray(answer) ? "" : (answer ?? "")}
              onChange={(e) => updateAnswer(e.target.value)}
            />
          ) : (
            <div className="max-h-64 min-h-0 divide-y overflow-y-auto overscroll-contain rounded-xl border bg-card/80">
              {question.choices.map((choice) => {
                const selected = Array.isArray(answer) ? answer : [];

                return (
                  <label
                    key={choice}
                    className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2 text-sm transition-colors hover:bg-muted/60 has-checked:bg-muted has-focus-visible:ring-2 has-focus-visible:ring-inset has-focus-visible:ring-ring"
                  >
                    {question.multiple ? (
                      <Checkbox
                        checked={selected.includes(choice)}
                        onCheckedChange={(checked) => {
                          const remaining = selected.filter(
                            (value) => value !== choice && (!checked || !exclusive(value)),
                          );

                          const next = checked && exclusive(choice) ? [choice] : remaining;

                          if (checked && !exclusive(choice)) next.push(choice);
                          updateAnswer(next);
                        }}
                      />
                    ) : (
                      <input
                        type="radio"
                        name={question.id}
                        checked={answer === choice}
                        onChange={() => updateAnswer(choice)}
                      />
                    )}
                    {choice}
                  </label>
                );
              })}
            </div>
          )}
        </FieldSet>
      )}
      <div className="flex shrink-0 flex-col gap-2">
        <form.Subscribe selector={(state) => state.isSubmitting}>
          {(submitting) => (
            <Button
              size="hero"
              type="submit"
              loading={submitting}
              disabled={advancing || Boolean(question && !hasAnswer(answer))}
            >
              <output>
                {advancing
                  ? "Moving to the next question…"
                  : index === setupQuestions.length - 1
                    ? "Create workspace"
                    : "Continue"}
              </output>
            </Button>
          )}
        </form.Subscribe>
        {/* Back and Cancel share one row, in equal columns, to keep the form short. */}
        {(question || onCancel) && (
          <div className="grid auto-cols-fr grid-flow-col gap-2">
            {question && (
              <Button
                size="hero"
                type="button"
                variant="secondary"
                onClick={() => void setStep(setupQuestions[index - 1]?.id ?? null)}
              >
                Back
              </Button>
            )}
            {onCancel && (
              <Button size="hero" type="button" variant="secondary" onClick={onCancel}>
                Cancel
              </Button>
            )}
          </div>
        )}
      </div>
    </form>
  );
}
