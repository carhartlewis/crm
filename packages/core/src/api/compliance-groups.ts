import { FrameworksApi } from "./frameworks.ts";
import { ControlsApi } from "./controls.ts";
import { EvidenceApi } from "./evidence.ts";
import { TasksApi } from "./tasks.ts";
import { PeopleApi } from "./people.ts";
import { PoliciesApi } from "./policies.ts";
import { VendorsApi } from "./vendors.ts";
import { RisksApi } from "./risks.ts";

/** The phase 1 compliance groups, in the order they join `CompApi`. */
export const COMPLIANCE_GROUPS = [
  FrameworksApi,
  ControlsApi,
  EvidenceApi,
  TasksApi,
  PeopleApi,
  PoliciesApi,
  VendorsApi,
  RisksApi,
] as const;
