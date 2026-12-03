import { readProfileRules, type ProfileKey } from "@comp/core/company-profile/settings";
import { REPORTING_CURRENCY } from "@comp/core/records";
import { useMemo } from "react";
import { createOptimisticAction, useLiveQuery } from "@tanstack/react-db";
import { mutationOptions } from "@tanstack/react-query";
import { workspaceSettingsCollection } from "./money.ts";
import { syncedWrite } from "./sync-collections.ts";

export function useProfileRules(workspaceId: string) {
  const { data = [] } = useLiveQuery({
    query: (q) => q.from({ settings: workspaceSettingsCollection(workspaceId) }),
  });

  const stored = data[0]?.company_field_rules;

  return useMemo(() => readProfileRules(stored), [stored]);
}

interface ProfileEdit {
  key: ProfileKey;
  options: readonly string[] | null;
  previous: readonly string[] | null;
  rename?: { from: string; to: string };
}

export const profileMutation = (workspaceId: string) =>
  mutationOptions({
    mutationFn: async (edit: ProfileEdit) => {
      const settings = workspaceSettingsCollection(workspaceId);

      const apply = createOptimisticAction<ProfileEdit>({
        onMutate: ({ key, options }) => {
          const row = settings.get(workspaceId);
          const rules = readProfileRules(row?.company_field_rules);

          if (options === null) delete rules[key];
          else rules[key] = options;
          const stored = JSON.stringify(rules);

          if (row)
            settings.update(workspaceId, (draft) => {
              draft.company_field_rules = stored;
              draft.updated_at = new Date().toISOString();
            });
          else
            settings.insert({
              workspace_id: workspaceId,
              company_field_rules: stored,
              reporting_currency: REPORTING_CURRENCY,
              updated_at: new Date().toISOString(),
            });
        },
        mutationFn: async (input) => {
          const { txid } = await syncedWrite("/api/workspace-settings/company-fields", "PUT", {
            workspaceId,
            ...input,
          });

          await settings.utils.awaitTxId(txid);
        },
      });

      await apply(edit).when("settled");
    },
  });
